import { HotelError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { Occupancy } from '../core/types.ts';
import { occupancyIssues } from '../inventory/occupancy.ts';

/** What a search, a property page and a calendar assume when the guest has not said. */
export const DEFAULT_OCCUPANCY: Occupancy = { adults: 2, children: 0, rooms: 1 };

/**
 * OCCUPANCY_INVALID (issues at adults, children, rooms) unless the occupancy passes the rule
 * createHold applies (occupancyIssues), so nothing is offered that cannot be held.
 */
export function validateOccupancy(
  occupancy: Occupancy,
  settings: Pick<HotelSettings, 'maxRoomsPerHold'>,
): Occupancy {
  const issues = occupancyIssues(occupancy, settings);
  if (issues.length > 0) throw new HotelError('OCCUPANCY_INVALID', 'Invalid occupancy', { issues });
  return { adults: occupancy.adults, children: occupancy.children, rooms: occupancy.rooms };
}
