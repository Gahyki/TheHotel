import { type FieldIssue, HotelError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { Occupancy } from '../core/types.ts';

/** What a search, a property page and a calendar assume when the guest has not said. */
export const DEFAULT_OCCUPANCY: Occupancy = { adults: 2, children: 0, rooms: 1 };

/**
 * OCCUPANCY_INVALID unless adults >= 1, children >= 0 and 1 <= rooms <= maxRoomsPerHold, all
 * integers, with no more rooms than guests: the rule createHold applies, so nothing is offered that
 * cannot be held.
 */
export function validateOccupancy(
  occupancy: Occupancy,
  settings: Pick<HotelSettings, 'maxRoomsPerHold'>,
): Occupancy {
  const issues: FieldIssue[] = [];
  const { adults, children, rooms } = occupancy ?? {};
  if (!Number.isInteger(adults) || adults < 1) {
    issues.push({ path: 'adults', code: 'OCCUPANCY_INVALID' });
  }
  if (!Number.isInteger(children) || children < 0) {
    issues.push({ path: 'children', code: 'OCCUPANCY_INVALID' });
  }
  if (
    !Number.isInteger(rooms) ||
    rooms < 1 ||
    rooms > settings.maxRoomsPerHold ||
    rooms > adults + children
  ) {
    issues.push({ path: 'rooms', code: 'OCCUPANCY_INVALID' });
  }
  if (issues.length > 0) throw new HotelError('OCCUPANCY_INVALID', 'Invalid occupancy', { issues });
  return { adults, children, rooms };
}

/** The guests fit when every room holds at most maxGuests of them. */
export function fitsOccupancy(maxGuests: number, occupancy: Occupancy): boolean {
  return occupancy.adults + occupancy.children <= maxGuests * occupancy.rooms;
}
