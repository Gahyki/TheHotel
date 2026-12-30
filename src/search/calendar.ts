import type { HotelDeps } from '../core/deps.ts';
import { validationError } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import {
  addDays,
  compareIsoDates,
  eachNight,
  nightsBetween,
  parseIsoDate,
  todayInHotelZone,
} from '../dates/calendar.ts';
import { getAvailability } from '../inventory/availability.ts';
import { fitsOccupancy } from '../inventory/occupancy.ts';
import { consumptionTax } from '../pricing/quote.ts';
import { validateOccupancy } from './occupancy.ts';
import type { PropertyCalendarNight, PropertyCalendarQuery } from './types.ts';
import { compareText, findActiveProperty } from './views.ts';

const MAX_CALENDAR_NIGHTS = 92;

/**
 * One entry per night of [from, to): the room types open for the occupancy and the lowest nightly
 * "from" price. Read-only, like getAvailability (expired holds do not count). Throws
 * PROPERTY_NOT_FOUND, OCCUPANCY_INVALID, and VALIDATION_FAILED (issue on `to`) when to is not after
 * from or the range exceeds 92 nights.
 */
export async function getPropertyCalendar(
  deps: HotelDeps,
  query: PropertyCalendarQuery,
): Promise<PropertyCalendarNight[]> {
  const from = parseIsoDate(query.from, 'from');
  const to = parseIsoDate(query.to, 'to');
  const length = nightsBetween(from, to);
  if (length < 1 || length > MAX_CALENDAR_NIGHTS) {
    throw validationError(
      [{ path: 'to', code: 'VALIDATION_FAILED' }],
      `The calendar covers 1 to ${MAX_CALENDAR_NIGHTS} nights`,
    );
  }
  const occupancy = validateOccupancy(query.occupancy, deps.settings);
  const property = await findActiveProperty(deps, { id: query.propertyId });
  const range = { checkIn: from, checkOut: to };
  const roomTypes = (
    await deps.db.orm.public.RoomType.where({ propertyId: property.id, active: true })
      .include('tier')
      .include('ratePlans', (plans) =>
        plans
          .where({ active: true })
          .include('rateDays', (days) =>
            days.where((day) => day.date.gte(from)).where((day) => day.date.lt(to)),
          ),
      )
      .all()
  )
    .filter((room) => room.ratePlans.length > 0 && fitsOccupancy(room.maxGuests, occupancy))
    .sort((a, b) => a.tier.rank - b.tier.rank || compareText(a.code, b.code));
  const availability = await getAvailability(deps, {
    roomTypeIds: roomTypes.map((room) => room.id),
    stay: range,
  });
  const freeByRoom = new Map(
    availability.map((entry) => [
      entry.roomTypeId,
      new Map(entry.nights.map((night) => [night.date, night.available])),
    ]),
  );
  const today = todayInHotelZone(deps.clock.now());
  const lastCheckIn = addDays(today, deps.settings.bookingHorizonDays);
  return eachNight(range).map((date): PropertyCalendarNight => {
    if (compareIsoDates(date, today) < 0 || compareIsoDates(date, lastCheckIn) > 0) {
      return { date, roomTypeIds: [], fromNightlyYen: null };
    }
    const open = roomTypes.filter(
      (room) => (freeByRoom.get(room.id)?.get(date) ?? 0) >= occupancy.rooms,
    );
    const prices = open.flatMap((room) =>
      room.ratePlans.map((plan) => {
        const rate = nightlyRate(plan, date);
        return rate + consumptionTax(rate, property.consumptionTaxBasisPoints);
      }),
    );
    return {
      date,
      roomTypeIds: open.map((room) => room.id),
      fromNightlyYen: prices.length > 0 ? Math.min(...prices) : null,
    };
  });
}

function nightlyRate(
  plan: {
    nightlyRateYen: number;
    rateDays: ReadonlyArray<{ date: string; nightlyRateYen: number }>;
  },
  date: IsoDate,
): number {
  return plan.rateDays.find((day) => day.date === date)?.nightlyRateYen ?? plan.nightlyRateYen;
}
