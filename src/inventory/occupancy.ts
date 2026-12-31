import { type FieldIssue, HotelError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { Occupancy } from '../core/types.ts';

/**
 * The one occupancy rule, for holds and for what search offers: whole numbers, at least one adult
 * and one room, no more rooms than guests or than maxRoomsPerHold. Issues at `${prefix}adults` etc.
 */
export function occupancyIssues(
  occupancy: Partial<Occupancy> | undefined,
  settings: Pick<HotelSettings, 'maxRoomsPerHold'>,
  prefix = '',
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const { adults, children, rooms } = occupancy ?? {};
  if (!Number.isInteger(adults) || (adults as number) < 1) {
    issues.push({ path: `${prefix}adults`, code: 'OCCUPANCY_INVALID' });
  }
  if (!Number.isInteger(children) || (children as number) < 0) {
    issues.push({ path: `${prefix}children`, code: 'OCCUPANCY_INVALID' });
  }
  if (
    !Number.isInteger(rooms) ||
    (rooms as number) < 1 ||
    (rooms as number) > settings.maxRoomsPerHold ||
    (rooms as number) > (adults as number) + (children as number)
  ) {
    issues.push({ path: `${prefix}rooms`, code: 'OCCUPANCY_INVALID' });
  }
  return issues;
}

/** The guests fit when every room holds at most maxGuests of them. */
export function fitsOccupancy(maxGuests: number, occupancy: Occupancy): boolean {
  return occupancy.adults + occupancy.children <= maxGuests * occupancy.rooms;
}

function refuse(issues: FieldIssue[], details: Record<string, unknown> = {}): never {
  throw new HotelError('OCCUPANCY_INVALID', 'Occupancy is not valid for this hold', {
    issues,
    ...details,
  });
}

/** occupancyIssues at `occupancy.*`; throws OCCUPANCY_INVALID. */
export function assertHoldOccupancy(
  occupancy: Occupancy,
  settings: Pick<HotelSettings, 'maxRoomsPerHold'>,
): void {
  const issues = occupancyIssues(occupancy, settings, 'occupancy.');
  if (issues.length > 0) refuse(issues, { maxRoomsPerHold: settings.maxRoomsPerHold });
}

/** Every guest needs a bed: at most maxGuests per room. */
export function assertOccupancyFits(occupancy: Occupancy, maxGuests: number): void {
  if (!fitsOccupancy(maxGuests, occupancy)) {
    refuse([{ path: 'occupancy', code: 'OCCUPANCY_INVALID' }], { maxGuests });
  }
}
