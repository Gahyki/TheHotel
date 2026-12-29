import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { CreateHoldInput, HoldView, SweepResult } from './types.ts';

/**
 * One transaction: lock the stay's InventoryDay rows (see locking.ts), sweep expired holds on them,
 * check every night has room, add `rooms` to each day's allocated, insert the Hold and its
 * NightAllocations with expiresAt = now + settings.holdMinutes.
 * Throws INVENTORY_UNAVAILABLE, RATE_NOT_AVAILABLE, STAY_* and OCCUPANCY_INVALID.
 */
export async function createHold(_deps: HotelDeps, _input: CreateHoldInput): Promise<HoldView> {
  return notImplemented('createHold');
}

/** Throws HOLD_NOT_FOUND. An active hold past its expiresAt is reported with status 'active'; check expiresAt. */
export async function getHold(_deps: HotelDeps, _holdId: string): Promise<HoldView> {
  return notImplemented('getHold');
}

/** Gives the rooms back now. Throws HOLD_NOT_ACTIVE for converted or released holds. */
export async function releaseHold(
  _deps: HotelDeps,
  _holdId: string,
  _reason: 'guest_abandoned' | 'admin',
): Promise<void> {
  return notImplemented('releaseHold');
}

/**
 * Releases active holds past expiresAt (reason 'expired'), cancels their pending bookings, and gives
 * the rooms back. Skips holds whose booking has an unsettled payment attempt; those are settled by
 * resolvePendingPayments first. Safe to run concurrently (SKIP LOCKED).
 */
export async function sweepExpiredHolds(
  _deps: HotelDeps,
  _options?: { limit?: number },
): Promise<SweepResult> {
  return notImplemented('sweepExpiredHolds');
}
