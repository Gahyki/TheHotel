import type { HotelSettings } from '../core/settings.ts';
import type { HoldReleaseReason, IsoDate } from '../core/types.ts';
import { eachNight } from '../dates/calendar.ts';
import type { HotelTx } from '../db/client.ts';
import {
  type LockedDay,
  lockInventoryDays,
  releaseExpiredOnDays,
  releaseHoldNights,
} from './locking.ts';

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
async function markHoldReleased(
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

/**
 * With the Hold row locked, the writer protocol on its days (lock, release expired rows), then every
 * night it still has is released and an active hold is marked released.
 */
export async function releaseHoldRooms(
  tx: HotelTx,
  hold: HoldRow,
  reason: HoldReleaseReason,
  now: Date,
): Promise<void> {
  const days = await lockHoldDays(tx, hold);
  await releaseExpiredOnDays(tx, days, now);
  await releaseHoldNights(tx, hold.id, days, now);
  await markHoldReleased(tx, hold, reason, now);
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
 * Payment grace before an authorize is sent, with the Hold row already locked: locks the hold's
 * days, then sets expiresAt to max(expiresAt, min(now + paymentGraceSeconds, deadline)) on the hold
 * and its unreleased hold rows, so a payment never keeps the rooms past the booking's
 * paymentDeadline. Returns the new expiry, or null (and changes nothing) when the hold is not
 * active, a night was already released (the rooms are gone) or the expiry would leave the call
 * less than paymentAttemptStaleSeconds, the longest it may stay in flight.
 */
export async function extendHoldForPayment(
  tx: HotelTx,
  hold: HoldRow,
  now: Date,
  settings: Pick<HotelSettings, 'paymentGraceSeconds' | 'paymentAttemptStaleSeconds'>,
  deadline: Date,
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
  const wanted = Math.min(now.getTime() + settings.paymentGraceSeconds * 1000, deadline.getTime());
  const until = new Date(Math.max(hold.expiresAt.getTime(), wanted));
  if (until.getTime() - now.getTime() < settings.paymentAttemptStaleSeconds * 1000) return null;
  await setHoldExpiry(tx, hold.id, until);
  return until;
}

/**
 * After a decline, with the Hold row locked: locks the hold's days, then ends the hold and its
 * unreleased hold rows by `lastSend` where they last longer (a payment grace kept them for a call
 * that is no longer in flight), so the rooms are back on sale by the payBefore the guest is given.
 */
export async function endHoldByLastSend(tx: HotelTx, hold: HoldRow, lastSend: Date): Promise<void> {
  await lockHoldDays(tx, hold);
  const until = new Date(Math.min(hold.expiresAt.getTime(), lastSend.getTime()));
  await setHoldExpiry(tx, hold.id, until);
}

/** With the hold's days locked: the hold and its unreleased hold rows expire at `until`. */
async function setHoldExpiry(tx: HotelTx, holdId: string, until: Date): Promise<void> {
  await tx.orm.public.NightAllocation.where({
    holdId,
    releasedAt: null,
    bookingId: null,
  }).updateAndCount({ expiresAt: until });
  await tx.orm.public.Hold.where({ id: holdId }).updateAndCount({ expiresAt: until });
}
