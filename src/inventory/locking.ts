import { notImplemented } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import type { HotelTx } from '../db/client.ts';

export interface LockedDay {
  id: string;
  date: IsoDate;
  total: number;
  allocated: number;
  stopSell: boolean;
}

/**
 * The only way writers touch inventory: SELECT ... FOR NO KEY UPDATE on the room type's InventoryDay
 * rows for `dates`, ordered by date ascending, inside `tx`. Missing rows are returned as absent, never
 * created. Callers that lock Hold rows lock them first (global order in docs/architecture.md).
 */
export async function lockInventoryDays(
  _tx: HotelTx,
  _roomTypeId: string,
  _dates: readonly IsoDate[],
): Promise<LockedDay[]> {
  return notImplemented('lockInventoryDays');
}

/**
 * Inside tx, on days already locked: one predicate-guarded statement,
 * `UPDATE "NightAllocation" SET "releasedAt" = now WHERE "inventoryDayId" = ANY(days)
 *  AND "releasedAt" IS NULL AND "bookingId" IS NULL AND "expiresAt" <= now RETURNING ...`,
 * then subtracts the returned rooms from each day's allocated. Never selects ids first, never
 * touches Hold rows. Returns the rooms released.
 */
export async function releaseExpiredOnDays(
  _tx: HotelTx,
  _days: readonly LockedDay[],
  _now: Date,
): Promise<number> {
  return notImplemented('releaseExpiredOnDays');
}
