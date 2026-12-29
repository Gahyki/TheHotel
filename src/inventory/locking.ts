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
 * rows for `dates`, ordered by date ascending, inside `tx`. Missing rows are returned as absent, never created.
 */
export async function lockInventoryDays(
  _tx: HotelTx,
  _roomTypeId: string,
  _dates: readonly IsoDate[],
): Promise<LockedDay[]> {
  return notImplemented('lockInventoryDays');
}

/** Inside tx, on days already locked: release expired, unreleased hold allocations and decrement allocated. */
export async function releaseExpiredOnDays(
  _tx: HotelTx,
  _days: readonly LockedDay[],
  _now: Date,
): Promise<number> {
  return notImplemented('releaseExpiredOnDays');
}
