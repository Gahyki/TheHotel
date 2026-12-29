import type { HoldReleaseReason, IsoDate } from '../core/types.ts';
import { eachNight } from '../dates/calendar.ts';
import type { HotelTx } from '../db/client.ts';
import { type LockedDay, lockInventoryDays } from './locking.ts';

/** Step 2 of the lock order: the Hold row, FOR NO KEY UPDATE. */
export async function lockHold(tx: HotelTx, holdId: string) {
  return tx.orm.public.Hold.where({ id: holdId }).forNoKeyUpdate().first();
}

export type HoldRow = NonNullable<Awaited<ReturnType<typeof lockHold>>>;

export function holdNights(hold: Pick<HoldRow, 'checkIn' | 'checkOut'>): IsoDate[] {
  return eachNight({ checkIn: hold.checkIn as IsoDate, checkOut: hold.checkOut as IsoDate });
}

/** Step 3, after lockHold: the hold's nights. */
export function lockHoldDays(tx: HotelTx, hold: HoldRow): Promise<LockedDay[]> {
  return lockInventoryDays(tx, hold.roomTypeId, holdNights(hold));
}

/** An active hold becomes released and loses its client key; other holds are left as they are. */
export async function markHoldReleased(
  tx: HotelTx,
  hold: HoldRow,
  reason: HoldReleaseReason,
  now: Date,
): Promise<void> {
  if (hold.status !== 'active') return;
  await tx.orm.public.Hold.where({ id: hold.id, status: 'active' }).updateAndCount({
    status: 'released',
    releasedAt: now,
    releaseReason: reason,
    clientKey: null,
  });
}

export async function markHoldConverted(tx: HotelTx, holdId: string): Promise<void> {
  await tx.orm.public.Hold.where({ id: holdId }).updateAndCount({
    status: 'converted',
    releasedAt: null,
    releaseReason: null,
    clientKey: null,
  });
}

/**
 * Payment grace, with the Hold row already locked: locks the hold's days, then sets expiresAt to
 * max(expiresAt, now + graceSeconds) on the hold and its unreleased hold rows. Returns the new
 * expiry, or null (and changes nothing) when the hold is not active or a night was already
 * released, so the rooms are gone.
 */
export async function extendHoldForPayment(
  tx: HotelTx,
  hold: HoldRow,
  now: Date,
  graceSeconds: number,
): Promise<Date | null> {
  const nights = holdNights(hold);
  await lockHoldDays(tx, hold);
  if (hold.status !== 'active') return null;
  const kept = await tx.orm.public.NightAllocation.where({
    holdId: hold.id,
    releasedAt: null,
    bookingId: null,
  }).aggregate((a) => ({ rows: a.count() }));
  if (kept.rows < nights.length) return null;
  const until = new Date(Math.max(hold.expiresAt.getTime(), now.getTime() + graceSeconds * 1000));
  await tx.orm.public.NightAllocation.where({
    holdId: hold.id,
    releasedAt: null,
    bookingId: null,
  }).updateAndCount({ expiresAt: until });
  await tx.orm.public.Hold.where({ id: hold.id }).updateAndCount({ expiresAt: until });
  return until;
}
