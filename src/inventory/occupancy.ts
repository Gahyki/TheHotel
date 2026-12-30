import { type FieldIssue, HotelError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { Occupancy } from '../core/types.ts';

function refuse(issues: FieldIssue[], details: Record<string, unknown> = {}): never {
  throw new HotelError('OCCUPANCY_INVALID', 'Occupancy is not valid for this hold', {
    issues,
    ...details,
  });
}

/** Whole numbers, at least one adult and one room, no more rooms than guests or than maxRoomsPerHold. */
export function assertHoldOccupancy(
  occupancy: Occupancy,
  settings: Pick<HotelSettings, 'maxRoomsPerHold'>,
): void {
  const issues: FieldIssue[] = [];
  const { adults, children, rooms } = occupancy;
  if (!Number.isInteger(adults) || adults < 1) {
    issues.push({ path: 'occupancy.adults', code: 'OCCUPANCY_INVALID' });
  }
  if (!Number.isInteger(children) || children < 0) {
    issues.push({ path: 'occupancy.children', code: 'OCCUPANCY_INVALID' });
  }
  if (
    !Number.isInteger(rooms) ||
    rooms < 1 ||
    rooms > settings.maxRoomsPerHold ||
    rooms > adults + children
  ) {
    issues.push({ path: 'occupancy.rooms', code: 'OCCUPANCY_INVALID' });
  }
  if (issues.length > 0) refuse(issues, { maxRoomsPerHold: settings.maxRoomsPerHold });
}

/** Every guest needs a bed: at most maxGuests per room. */
export function assertOccupancyFits(occupancy: Occupancy, maxGuests: number): void {
  if (occupancy.adults + occupancy.children > maxGuests * occupancy.rooms) {
    refuse([{ path: 'occupancy', code: 'OCCUPANCY_INVALID' }], { maxGuests });
  }
}
