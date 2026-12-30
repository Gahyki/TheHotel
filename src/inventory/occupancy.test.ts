import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { assertHoldOccupancy, assertOccupancyFits } from './occupancy.ts';

const settings = { maxRoomsPerHold: 4 };

function codeOf(run: () => void): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof HotelError ? error.code : 'other';
  }
}

describe('assertHoldOccupancy', () => {
  it('accepts whole numbers with an adult, a room, and up to maxRoomsPerHold rooms', () => {
    expect(codeOf(() => assertHoldOccupancy({ adults: 1, children: 0, rooms: 1 }, settings))).toBe(
      null,
    );
    expect(codeOf(() => assertHoldOccupancy({ adults: 2, children: 2, rooms: 4 }, settings))).toBe(
      null,
    );
  });

  it('refuses rooms above maxRoomsPerHold, empty rooms, no adult and fractions', () => {
    for (const occupancy of [
      { adults: 5, children: 0, rooms: 5 },
      { adults: 1, children: 0, rooms: 2 },
      { adults: 0, children: 2, rooms: 1 },
      { adults: 1, children: -1, rooms: 1 },
      { adults: 1.5, children: 0, rooms: 1 },
      { adults: 2, children: 0, rooms: 0 },
    ]) {
      expect(codeOf(() => assertHoldOccupancy(occupancy, settings))).toBe('OCCUPANCY_INVALID');
    }
  });

  it('names the field that is wrong', () => {
    try {
      assertHoldOccupancy({ adults: 5, children: 0, rooms: 5 }, settings);
    } catch (error) {
      expect((error as HotelError).details.issues).toEqual([
        { path: 'occupancy.rooms', code: 'OCCUPANCY_INVALID' },
      ]);
    }
  });
});

describe('assertOccupancyFits', () => {
  it('allows at most maxGuests per room', () => {
    expect(codeOf(() => assertOccupancyFits({ adults: 3, children: 1, rooms: 2 }, 2))).toBe(null);
    expect(codeOf(() => assertOccupancyFits({ adults: 3, children: 2, rooms: 2 }, 2))).toBe(
      'OCCUPANCY_INVALID',
    );
  });
});
