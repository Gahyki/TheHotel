import type { HotelDeps } from '../core/deps.ts';
import { validationError } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import {
  addDays,
  compareIsoDates,
  eachNight,
  nightsBetween,
  parseIsoDate,
  todayInZone,
} from '../dates/calendar.ts';
import { getAvailability } from '../inventory/availability.ts';
import { fitsOccupancy } from '../inventory/occupancy.ts';
import { computeTax } from '../pricing/quote.ts';
import { validateOccupancy } from './occupancy.ts';
import type { PropertyCalendarNight, PropertyCalendarQuery } from './types.ts';
import { compareText, findActiveProperty } from './views.ts';

const MAX_CALENDAR_NIGHTS = 92;

/**
 * One entry per night of [from, to): the room types open for the occupancy and the lowest nightly
 * "from" price as the property enters it, with its tax beside it, in the property's currency; the
 * site decides whether to show it with or without the tax. Today and the horizon are the
 * property's own (its zone): nights from today until a stay that checks in on the last check-in
 * day (today + bookingHorizonDays) ends are open, and checkInAllowed says which may start one.
 * Read-only, like getAvailability (expired holds do not count). Throws PROPERTY_NOT_FOUND,
 * OCCUPANCY_INVALID, and VALIDATION_FAILED (issue on `to`) when to is not after from or the range
 * exceeds 92 nights.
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
  const today = todayInZone(deps.clock.now(), property.timezone);
  const tax = {
    basisPoints: property.taxBasisPoints,
    included: property.pricesIncludeTax,
    rounding: property.taxRounding,
  };
  const { bookingHorizonDays, maxStayNights } = deps.settings;
  const lastCheckIn = addDays(today, bookingHorizonDays);
  const lastNight = addDays(lastCheckIn, maxStayNights - 1);
  const taxIncluded = tax.included;
  return eachNight(range).map((date): PropertyCalendarNight => {
    if (compareIsoDates(date, today) < 0 || compareIsoDates(date, lastNight) > 0) {
      return {
        date,
        checkInAllowed: false,
        roomTypeIds: [],
        fromNightly: null,
        fromNightlyTax: null,
        taxIncluded,
      };
    }
    const open = roomTypes.filter(
      (room) => (freeByRoom.get(room.id)?.get(date) ?? 0) >= occupancy.rooms,
    );
    const rates = open.flatMap((room) => room.ratePlans.map((plan) => nightlyRate(plan, date)));
    // computeTax never falls as the rate rises, so the lowest rate also has the lowest tax.
    const fromNightly = rates.length > 0 ? Math.min(...rates) : null;
    return {
      date,
      checkInAllowed: compareIsoDates(date, lastCheckIn) <= 0,
      roomTypeIds: open.map((room) => room.id),
      fromNightly,
      fromNightlyTax: fromNightly === null ? null : computeTax(fromNightly, tax),
      taxIncluded,
    };
  });
}

function nightlyRate(
  plan: {
    nightlyRate: number;
    rateDays: ReadonlyArray<{ date: string; nightlyRate: number }>;
  },
  date: IsoDate,
): number {
  return plan.rateDays.find((day) => day.date === date)?.nightlyRate ?? plan.nightlyRate;
}
