import { HotelError } from '../core/errors.ts';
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
  tx: HotelTx,
  roomTypeId: string,
  dates: readonly IsoDate[],
): Promise<LockedDay[]> {
  if (dates.length === 0) return [];
  const rows = await tx.orm.public.InventoryDay.where({ roomTypeId })
    .where((day) => day.date.in([...dates]))
    .select('id', 'date', 'total', 'allocated', 'stopSell')
    .orderBy((day) => day.date.asc())
    .forNoKeyUpdate()
    .all();
  return rows.map((row) => ({ ...row, date: row.date as IsoDate }));
}

/**
 * Adds `rooms` to locked days (each must hasRoom; negative gives rooms back) in one statement, and
 * on the passed objects.
 */
export async function addRooms(
  tx: HotelTx,
  days: readonly LockedDay[],
  rooms: number,
): Promise<void> {
  if (days.length === 0) return;
  await tx.orm.public.InventoryDay.where((d) => d.id.in(days.map((day) => day.id))).updateAndCount(
    (d, { fns }) => ({ allocated: fns.raw`${d.allocated} + ${rooms}`.returns('pg/int4@1') }),
  );
  for (const day of days) day.allocated += rooms;
}

/**
 * Subtracts released rooms from their locked days: one statement per distinct amount (usually
 * one), so lock time does not grow with the stay's length.
 */
async function subtractReleased(
  tx: HotelTx,
  days: readonly LockedDay[],
  released: ReadonlyArray<{ inventoryDayId: string; rooms: number }>,
): Promise<number> {
  const byDay = new Map<string, number>();
  for (const row of released) {
    byDay.set(row.inventoryDayId, (byDay.get(row.inventoryDayId) ?? 0) + row.rooms);
  }
  const byAmount = new Map<number, LockedDay[]>();
  for (const day of days) {
    const rooms = byDay.get(day.id);
    if (rooms) byAmount.set(rooms, [...(byAmount.get(rooms) ?? []), day]);
  }
  for (const [rooms, group] of byAmount) await addRooms(tx, group, -rooms);
  return released.reduce((sum, row) => sum + row.rooms, 0);
}

/**
 * Inside tx, on days already locked: one predicate-guarded statement,
 * `UPDATE "NightAllocation" SET "releasedAt" = now WHERE "inventoryDayId" = ANY(days)
 *  AND "releasedAt" IS NULL AND "bookingId" IS NULL AND "expiresAt" <= now RETURNING ...`,
 * then subtracts the returned rooms from each day's allocated (on the passed objects too). Never
 * selects ids first, never touches Hold rows. Returns the rooms released.
 */
export async function releaseExpiredOnDays(
  tx: HotelTx,
  days: readonly LockedDay[],
  now: Date,
): Promise<number> {
  if (days.length === 0) return 0;
  const released = await tx.orm.public.NightAllocation.where((a) =>
    a.inventoryDayId.in(days.map((day) => day.id)),
  )
    .where({ releasedAt: null, bookingId: null })
    .where((a) => a.expiresAt.lte(now))
    .select('inventoryDayId', 'rooms')
    .updateAll({ releasedAt: now });
  return subtractReleased(tx, days, released);
}

/**
 * Inside tx, on the hold's locked days: releases every unreleased row of the hold, held or booked,
 * and subtracts its rooms. Returns the rooms released.
 */
export async function releaseHoldNights(
  tx: HotelTx,
  holdId: string,
  days: readonly LockedDay[],
  now: Date,
): Promise<number> {
  const released = await tx.orm.public.NightAllocation.where({ holdId, releasedAt: null })
    .select('inventoryDayId', 'rooms')
    .updateAll({ releasedAt: now });
  return subtractReleased(tx, days, released);
}

export function hasRoom(day: LockedDay, rooms: number): boolean {
  return !day.stopSell && day.total - day.allocated >= rooms;
}

/**
 * Inside tx, on locked days already tidied with releaseExpiredOnDays: throws INVENTORY_UNAVAILABLE
 * unless every night has a row, is on sale and has `rooms` free, then adds `rooms` to each.
 */
export async function allocateRooms(
  tx: HotelTx,
  days: readonly LockedDay[],
  nights: readonly IsoDate[],
  rooms: number,
): Promise<LockedDay[]> {
  const byDate = new Map(days.map((day) => [day.date, day]));
  const short = nights.filter((date) => {
    const day = byDate.get(date);
    return !day || !hasRoom(day, rooms);
  });
  if (short.length > 0) {
    throw new HotelError('INVENTORY_UNAVAILABLE', 'Not enough rooms for these dates', {
      dates: short,
    });
  }
  const taken = nights.map((date) => byDate.get(date) as LockedDay);
  await addRooms(tx, taken, rooms);
  return taken;
}
