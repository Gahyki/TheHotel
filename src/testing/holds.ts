import { HotelError } from '../core/errors.ts';
import type { HotelDb } from '../db/client.ts';

/**
 * Makes an active hold expire at `now`, as if its time had run out: the hold's expiresAt and that of
 * its unreleased hold rows (bookingId null) become `now`. Releases nothing; readers then treat the
 * rooms as free and the sweep tidies them. For tests and E2E only. Throws HOLD_NOT_FOUND and
 * HOLD_NOT_ACTIVE.
 */
export async function expireHoldNow(db: HotelDb, holdId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const orm = tx.orm.public;
    const hold = await orm.Hold.where({ id: holdId }).select('status').forNoKeyUpdate().first();
    if (!hold) throw new HotelError('HOLD_NOT_FOUND', 'Hold not found', { holdId });
    if (hold.status !== 'active') {
      throw new HotelError('HOLD_NOT_ACTIVE', 'Hold is not active', { holdId });
    }
    await orm.Hold.where({ id: holdId }).updateFirst({ expiresAt: now });
    await orm.NightAllocation.where({ holdId, releasedAt: null, bookingId: null }).updateAndCount({
      expiresAt: now,
    });
  });
}
