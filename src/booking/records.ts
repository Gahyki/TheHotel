import { HotelError } from '../core/errors.ts';
import type {
  BookingCancellationCode,
  BookingStatus,
  CancellationActor,
  HoldReleaseReason,
  Locale,
} from '../core/types.ts';
import type { HotelDb, HotelQueryable, HotelTx } from '../db/client.ts';
import { runTransaction } from '../db/tx.ts';
import { type HoldRow, lockHold, lockHoldDays, markHoldReleased } from '../inventory/hold-rows.ts';
import { releaseExpiredOnDays, releaseHoldNights } from '../inventory/locking.ts';
import type { ValidGuest } from '../profiles/types.ts';
import { detectNameScript, normalizePhone } from '../profiles/validation.ts';
import { assertTransition } from './state.ts';

export async function loadBookingRow(db: HotelQueryable, bookingId: string) {
  return db.orm.public.Booking.where({ id: bookingId }).first();
}

export type BookingRow = NonNullable<Awaited<ReturnType<typeof loadBookingRow>>>;

/**
 * One transaction that locks the booking's Hold row first (every booking and attempt write goes
 * through it, so they follow the global lock order), then reads the booking. BOOKING_NOT_FOUND.
 */
export async function withBookingLocked<T>(
  db: HotelDb,
  bookingId: string,
  run: (tx: HotelTx, hold: HoldRow, booking: BookingRow) => Promise<T>,
): Promise<T> {
  return runTransaction(db, async (tx) => {
    const ref = await tx.orm.public.Booking.where({ id: bookingId }).select('holdId').first();
    if (!ref) throw new HotelError('BOOKING_NOT_FOUND', 'Booking not found', { bookingId });
    const hold = await lockHold(tx, ref.holdId);
    const booking = await loadBookingRow(tx, bookingId);
    if (!hold || !booking) throw new Error(`booking ${bookingId} has no hold`);
    return run(tx, hold, booking);
  });
}

type StatusColumns = Partial<
  Pick<
    BookingRow,
    | 'confirmedAt'
    | 'cancelledAt'
    | 'cancelledBy'
    | 'cancellationCode'
    | 'cancellationReason'
    | 'cancellationFeeYen'
    | 'checkedInAt'
    | 'checkedOutAt'
    | 'noShowAt'
  >
>;

/** Moves the booking from the status it was read with; throws BOOKING_STATE_INVALID if not allowed. */
export async function setBookingStatus(
  tx: HotelTx,
  booking: Pick<BookingRow, 'id' | 'status'>,
  to: BookingStatus,
  columns: StatusColumns = {},
): Promise<void> {
  assertTransition(booking.status, to);
  const changed = await tx.orm.public.Booking.where({
    id: booking.id,
    status: booking.status,
  }).updateAndCount({ ...columns, status: to });
  if (changed !== 1) throw new Error(`booking ${booking.id} changed under its hold lock`);
}

export interface Cancellation {
  by: CancellationActor;
  code: BookingCancellationCode;
  now: Date;
  reason?: string | null;
  feeYen?: number | null;
}

export async function cancelBookingRow(
  tx: HotelTx,
  booking: Pick<BookingRow, 'id' | 'status'>,
  cancellation: Cancellation,
): Promise<void> {
  await setBookingStatus(tx, booking, 'cancelled', {
    cancelledAt: cancellation.now,
    cancelledBy: cancellation.by,
    cancellationCode: cancellation.code,
    cancellationReason: cancellation.reason ?? null,
    cancellationFeeYen: cancellation.feeYen ?? null,
  });
}

/**
 * With the Hold row locked: the writer protocol on the hold's days (lock, release expired rows),
 * then every night the hold still has is released, the hold is marked released and the booking
 * cancelled.
 */
export async function releaseAndCancel(
  tx: HotelTx,
  hold: HoldRow,
  booking: Pick<BookingRow, 'id' | 'status'>,
  cancellation: Cancellation & { holdReason: HoldReleaseReason },
): Promise<void> {
  const days = await lockHoldDays(tx, hold);
  await releaseExpiredOnDays(tx, days, cancellation.now);
  await releaseHoldNights(tx, hold.id, days, cancellation.now);
  await markHoldReleased(tx, hold, cancellation.holdReason, cancellation.now);
  await cancelBookingRow(tx, booking, cancellation);
}

/**
 * The guest as the booking stored them, for the profile refresh when the confirmation happens in a
 * later request than the booking. The booking keeps no marketing consent, so the profile keeps its
 * own. Null after erasure.
 */
export async function guestFromBooking(
  tx: HotelTx,
  booking: BookingRow,
): Promise<ValidGuest | null> {
  const {
    guestGivenName: givenName,
    guestFamilyName: familyName,
    guestGivenNameLatin: givenNameLatin,
    guestFamilyNameLatin: familyNameLatin,
    guestEmail: email,
    guestPhoneE164: phoneE164,
  } = booking;
  if (!givenName || !familyName || !givenNameLatin || !familyNameLatin || !email || !phoneE164) {
    return null;
  }
  const profile = await tx.orm.public.GuestProfile.where({ id: booking.guestProfileId })
    .select('marketingEmailConsent')
    .first();
  return {
    givenName,
    familyName,
    nameScript: detectNameScript(`${familyName}${givenName}`),
    givenNameLatin,
    familyNameLatin,
    email,
    phoneE164,
    phoneCountry: normalizePhone(phoneE164).country,
    locale: booking.locale as Locale,
    marketingEmailConsent: profile?.marketingEmailConsent ?? false,
    specialRequests: booking.specialRequests,
  };
}
