import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { CreateHoldInput, HoldView, SweepResult } from './types.ts';

/**
 * One transaction (runTransaction), locks in the global order of docs/architecture.md:
 * 1. With a clientKey: pg_advisory_xact_lock(4600, hashtext(clientKey)), then count that key's
 *    active holds with expiresAt > now; at settings.maxActiveHoldsPerClient throw HOLD_LIMIT_REACHED.
 * 2. lockInventoryDays for the stay, releaseExpiredOnDays on them, check every night has room.
 * 3. Add `rooms` to each day's allocated; insert the Hold (with clientKey) and its NightAllocations
 *    with expiresAt = now + settings.holdMinutes and bookingId null.
 * Throws OCCUPANCY_INVALID (also for rooms > settings.maxRoomsPerHold) before any lock, then
 * HOLD_LIMIT_REACHED, INVENTORY_UNAVAILABLE, RATE_NOT_AVAILABLE and STAY_*.
 */
export async function createHold(_deps: HotelDeps, _input: CreateHoldInput): Promise<HoldView> {
  return notImplemented('createHold');
}

/**
 * Throws HOLD_NOT_FOUND. An active hold past its expiresAt is reported with status 'active'; check
 * expiresAt. Includes the property, room type (with tier) and rate plan, whatever their availability.
 */
export async function getHold(_deps: HotelDeps, _holdId: string): Promise<HoldView> {
  return notImplemented('getHold');
}

/**
 * Gives the rooms back now (Hold row, then its days, as in the global lock order) and clears
 * clientKey; a pending booking on the hold is cancelled with code hold_released (actor guest for
 * 'guest_abandoned', admin for 'admin'). Throws HOLD_NOT_ACTIVE for converted or released holds,
 * and PAYMENT_IN_PROGRESS while its booking has an open or unsettled attempt.
 */
export async function releaseHold(
  _deps: HotelDeps,
  _holdId: string,
  _reason: 'guest_abandoned' | 'admin',
): Promise<void> {
  return notImplemented('releaseHold');
}

/**
 * Tidies expired holds; readers and writers already treat them as free. One hold per transaction:
 * pick an active hold past expiresAt with FOR NO KEY UPDATE SKIP LOCKED, lock its days, release its
 * unreleased hold rows (the releaser UPDATE in locking.ts), mark it released ('expired') and clear
 * clientKey. Its pending booking is cancelled (actor system, code hold_expired) only when no attempt
 * is open or unsettled; otherwise the booking stays pending for resolvePendingPayments, which ends an
 * abandoned action. Safe to run concurrently.
 */
export async function sweepExpiredHolds(
  _deps: HotelDeps,
  _options?: { limit?: number },
): Promise<SweepResult> {
  return notImplemented('sweepExpiredHolds');
}
