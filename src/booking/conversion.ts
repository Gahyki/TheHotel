import type { HotelSettings } from '../core/settings.ts';
import type { IsoDate } from '../core/types.ts';
import type { HotelTx } from '../db/client.ts';
import {
  type HoldRow,
  holdNights,
  lockHoldDays,
  markHoldConverted,
} from '../inventory/hold-rows.ts';
import { addRooms, hasRoom, type LockedDay, releaseExpiredOnDays } from '../inventory/locking.ts';
import { enqueueBookingMessage } from '../outbox/enqueue.ts';
import { refreshProfileFromBooking } from '../profiles/store.ts';
import type { ValidGuest } from '../profiles/types.ts';
import { type BookingRow, guestFromBooking, setBookingStatus } from './records.ts';

/** A night of the hold was released and has no room left; the conversion must roll back. */
export class InventoryLost extends Error {
  readonly date: IsoDate;

  constructor(date: IsoDate) {
    super(`no room left on ${date}`);
    this.name = 'InventoryLost';
    this.date = date;
  }
}

/**
 * The conversion, with the Hold row already locked: the stay's days, then
 * `UPDATE "NightAllocation" SET "bookingId", "expiresAt" = NULL WHERE "holdId" AND "releasedAt" IS NULL`.
 * A night missing from that was released after the hold expired: on its day expired rows are
 * released and, if the night still has room, the hold's row is claimed again; otherwise this throws
 * InventoryLost (run it in a savepoint). Then the hold is converted, the booking confirmed, the
 * profile refreshed and the confirmation email queued.
 */
export async function convertHold(
  tx: HotelTx,
  input: {
    hold: HoldRow;
    booking: BookingRow;
    guest: ValidGuest | null;
    now: Date;
    settings: Pick<HotelSettings, 'i18n'>;
  },
): Promise<void> {
  const { hold, booking, now } = input;
  const days = await lockHoldDays(tx, hold);
  const claimed = await tx.orm.public.NightAllocation.where({ holdId: hold.id, releasedAt: null })
    .select('date')
    .updateAll({ bookingId: booking.id, expiresAt: null });
  const claimedDates = new Set<string>(claimed.map((row) => row.date));
  const byDate = new Map(days.map((day) => [day.date, day]));
  const missingDays: LockedDay[] = [];
  for (const date of holdNights(hold)) {
    if (claimedDates.has(date)) continue;
    const day = byDate.get(date);
    if (!day) throw new InventoryLost(date);
    missingDays.push(day);
  }
  await releaseExpiredOnDays(tx, missingDays, now);
  const full = missingDays.find((day) => !hasRoom(day, hold.rooms));
  if (full) throw new InventoryLost(full.date);
  if (missingDays.length > 0) {
    const reclaimed = await tx.orm.public.NightAllocation.where({ holdId: hold.id })
      .where((a) => a.inventoryDayId.in(missingDays.map((day) => day.id)))
      .where((a) => a.releasedAt.isNotNull())
      .updateAndCount({ releasedAt: null, bookingId: booking.id, expiresAt: null });
    const [first] = missingDays;
    if (reclaimed !== missingDays.length && first) throw new InventoryLost(first.date);
    await addRooms(tx, missingDays, hold.rooms);
  }
  await markHoldConverted(tx, hold.id);
  await setBookingStatus(tx, booking, 'confirmed', { confirmedAt: now });
  const guest = input.guest ?? guestFromBooking(booking);
  if (guest) {
    await refreshProfileFromBooking(tx, {
      profileId: booking.guestProfileId,
      bookingId: booking.id,
      guest,
      now,
    });
  }
  await enqueueBookingMessage(
    tx,
    { kind: 'booking_confirmation', bookingId: booking.id, now },
    input.settings,
  );
}
