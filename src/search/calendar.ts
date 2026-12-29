import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { PropertyCalendarNight, PropertyCalendarQuery } from './types.ts';

/**
 * One entry per night of [from, to): the room types open for the occupancy and the lowest nightly
 * "from" price. Read-only, like getAvailability (expired holds do not count). Throws
 * PROPERTY_NOT_FOUND, OCCUPANCY_INVALID, and VALIDATION_FAILED (issue on `to`) when to is not after
 * from or the range exceeds 92 nights.
 */
export async function getPropertyCalendar(
  _deps: HotelDeps,
  _query: PropertyCalendarQuery,
): Promise<PropertyCalendarNight[]> {
  return notImplemented('getPropertyCalendar');
}
