import { hasActivePayment } from '../booking/attempts.ts';
import { cancelBookingRow } from '../booking/records.ts';
import type { HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import { assertBookableStay, eachNight, parseStay } from '../dates/calendar.ts';
import type { HotelTx } from '../db/client.ts';
import { runTransaction } from '../db/tx.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import { lockHold, lockHoldDays, markHoldReleased } from './hold-rows.ts';
import { isBookable, loadHoldView, loadOffer, policyFor, toHoldView } from './hold-view.ts';
import {
  allocateRooms,
  lockInventoryDays,
  releaseExpiredOnDays,
  releaseHoldNights,
} from './locking.ts';
import { assertHoldOccupancy, assertOccupancyFits } from './occupancy.ts';
import type { CreateHoldInput, HoldView, SweepResult } from './types.ts';

/** Step 1 of the lock order, then the count it guards. */
async function assertClientCap(
  tx: HotelTx,
  clientKey: string,
  now: Date,
  maxActiveHolds: number,
): Promise<void> {
  await tx.execute(
    tx.raw.sql`SELECT pg_advisory_xact_lock(4600, hashtext(${clientKey}))`.affectedCount().build(),
  );
  const { holds } = await tx.orm.public.Hold.where({ clientKey, status: 'active' })
    .where((h) => h.expiresAt.gt(now))
    .aggregate((a) => ({ holds: a.count() }));
  if (holds >= maxActiveHolds) {
    throw new HotelError('HOLD_LIMIT_REACHED', 'Too many active holds for this client', {
      maxActiveHoldsPerClient: maxActiveHolds,
    });
  }
}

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
export async function createHold(deps: HotelDeps, input: CreateHoldInput): Promise<HoldView> {
  const { settings } = deps;
  const { occupancy, clientKey } = input;
  assertHoldOccupancy(occupancy, settings);
  const stay = parseStay(input.stay);
  const now = deps.clock.now();
  assertBookableStay(stay, { now, settings });
  const offer = await loadOffer(deps.db, input.ratePlanId);
  if (!offer || !isBookable(offer)) {
    throw new HotelError('RATE_PLAN_NOT_FOUND', 'Rate plan not found', {
      ratePlanId: input.ratePlanId,
    });
  }
  assertOccupancyFits(occupancy, offer.roomType.maxGuests);
  const quote = await quoteRatePlan(deps.db, { ratePlanId: offer.id, stay, occupancy });
  const policy = policyFor(offer, stay.checkIn);
  const nights = eachNight(stay);
  const expiresAt = new Date(now.getTime() + settings.holdMinutes * 60_000);
  const hold = await runTransaction(deps.db, async (tx) => {
    if (clientKey !== null) {
      await assertClientCap(tx, clientKey, now, settings.maxActiveHoldsPerClient);
    }
    const days = await lockInventoryDays(tx, offer.roomTypeId, nights);
    await releaseExpiredOnDays(tx, days, now);
    const taken = await allocateRooms(tx, days, nights, occupancy.rooms);
    const row = await tx.orm.public.Hold.create({
      propertyId: offer.roomType.propertyId,
      roomTypeId: offer.roomTypeId,
      ratePlanId: offer.id,
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      rooms: occupancy.rooms,
      adults: occupancy.adults,
      children: occupancy.children,
      quotedTotalYen: quote.totalYen,
      clientKey,
      status: 'active',
      expiresAt,
    });
    await tx.orm.public.NightAllocation.createAndCount(
      taken.map((day) => ({
        inventoryDayId: day.id,
        holdId: row.id,
        date: day.date,
        rooms: occupancy.rooms,
        expiresAt,
      })),
    );
    return row;
  });
  return toHoldView(hold, offer, quote, policy);
}

/**
 * Throws HOLD_NOT_FOUND. An active hold past its expiresAt is reported with status 'active'; check
 * expiresAt. Includes the property, room type (with tier) and rate plan, whatever their availability.
 */
export async function getHold(deps: HotelDeps, holdId: string): Promise<HoldView> {
  return loadHoldView(deps.db, holdId);
}

/**
 * Gives the rooms back now (Hold row, then its days, as in the global lock order) and clears
 * clientKey; a pending booking on the hold is cancelled with code hold_released (actor guest for
 * 'guest_abandoned', admin for 'admin'). Throws HOLD_NOT_ACTIVE for converted or released holds,
 * and PAYMENT_IN_PROGRESS while its booking has an open or unsettled attempt.
 */
export async function releaseHold(
  deps: HotelDeps,
  holdId: string,
  reason: 'guest_abandoned' | 'admin',
): Promise<void> {
  const now = deps.clock.now();
  await runTransaction(deps.db, async (tx) => {
    const hold = await lockHold(tx, holdId);
    if (!hold) throw new HotelError('HOLD_NOT_FOUND', 'Hold not found', { holdId });
    if (hold.status !== 'active') {
      throw new HotelError('HOLD_NOT_ACTIVE', 'Hold is not active', { holdId });
    }
    const booking = await tx.orm.public.Booking.where({ holdId }).select('id', 'status').first();
    if (booking && (await hasActivePayment(tx, booking.id))) {
      throw new HotelError('PAYMENT_IN_PROGRESS', 'A payment for this hold is in progress', {
        bookingId: booking.id,
      });
    }
    const days = await lockHoldDays(tx, hold);
    await releaseExpiredOnDays(tx, days, now);
    await releaseHoldNights(tx, hold.id, days, now);
    await markHoldReleased(tx, hold, reason, now);
    if (booking?.status === 'pending') {
      await cancelBookingRow(tx, booking, {
        by: reason === 'admin' ? 'admin' : 'guest',
        code: 'hold_released',
        now,
      });
    }
  });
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
  deps: HotelDeps,
  options: { limit?: number } = {},
): Promise<SweepResult> {
  const limit = options.limit ?? 100;
  let released = 0;
  while (released < limit) {
    const swept = await runTransaction(deps.db, async (tx) => {
      const now = deps.clock.now();
      const hold = await tx.orm.public.Hold.where({ status: 'active' })
        .where((h) => h.expiresAt.lte(now))
        .orderBy((h) => h.expiresAt.asc())
        .forNoKeyUpdate({ skipLocked: true })
        .first();
      if (!hold) return false;
      const days = await lockHoldDays(tx, hold);
      await releaseExpiredOnDays(tx, days, now);
      await releaseHoldNights(tx, hold.id, days, now);
      await markHoldReleased(tx, hold, 'expired', now);
      const booking = await tx.orm.public.Booking.where({ holdId: hold.id, status: 'pending' })
        .select('id', 'status')
        .first();
      if (booking && !(await hasActivePayment(tx, booking.id))) {
        await cancelBookingRow(tx, booking, { by: 'system', code: 'hold_expired', now });
      }
      return true;
    });
    if (!swept) break;
    released += 1;
  }
  return { released };
}
