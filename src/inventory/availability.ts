import type { HotelDeps } from '../core/deps.ts';
import { eachNight } from '../dates/calendar.ts';
import type { AvailabilityQuery, NightAvailability, RoomTypeAvailability } from './types.ts';

/**
 * Read-only; takes no locks. A night is free when total - (allocated - expired, unreleased hold
 * rooms) > 0. Booked rows (bookingId set) never count as expired.
 */
export async function getAvailability(
  deps: Pick<HotelDeps, 'db' | 'clock'>,
  query: AvailabilityQuery,
): Promise<RoomTypeAvailability[]> {
  const nights = eachNight(query.stay);
  if (query.roomTypeIds.length === 0 || nights.length === 0) return [];
  const now = deps.clock.now();
  const roomTypeIds = [...query.roomTypeIds];
  const days = await deps.db.orm.public.InventoryDay.where((d) => d.roomTypeId.in(roomTypeIds))
    .where((d) => d.date.gte(query.stay.checkIn))
    .where((d) => d.date.lt(query.stay.checkOut))
    .select('id', 'roomTypeId', 'date', 'total', 'allocated', 'stopSell')
    .all();
  const dayIds = days.map((day) => day.id);
  const expired =
    dayIds.length === 0
      ? []
      : await deps.db.orm.public.NightAllocation.where((a) => a.inventoryDayId.in(dayIds))
          .where({ releasedAt: null, bookingId: null })
          .where((a) => a.expiresAt.lte(now))
          .select('inventoryDayId', 'rooms')
          .all();
  const expiredByDay = new Map<string, number>();
  for (const row of expired) {
    expiredByDay.set(row.inventoryDayId, (expiredByDay.get(row.inventoryDayId) ?? 0) + row.rooms);
  }
  return roomTypeIds.map((roomTypeId) => {
    const byDate = new Map(
      days.filter((day) => day.roomTypeId === roomTypeId).map((day) => [day.date, day]),
    );
    const perNight: NightAvailability[] = nights.map((date) => {
      const day = byDate.get(date);
      if (!day) return { date, total: 0, inUse: 0, available: 0, stopSell: false };
      const inUse = day.allocated - (expiredByDay.get(day.id) ?? 0);
      const available = day.stopSell ? 0 : Math.max(0, day.total - inUse);
      return { date, total: day.total, inUse, available, stopSell: day.stopSell };
    });
    return {
      roomTypeId,
      nights: perNight,
      availableRooms: Math.min(...perNight.map((night) => night.available)),
    };
  });
}
