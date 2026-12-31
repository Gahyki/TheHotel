import type { Clock } from '../core/clock.ts';

/**
 * 2028-02-25 10:00 in the fixtures' zone (UTC+12, FIXTURE_TIME_ZONE), while it is still 24 February
 * in UTC: stays from here can cross 29 February 2028.
 */
export const FIXED_NOW = '2028-02-24T22:00:00.000Z';

export interface TestClock extends Clock {
  set(at: Date | string): void;
  advance(by: { days?: number; hours?: number; minutes?: number; seconds?: number }): void;
}

export function createTestClock(start: Date | string = FIXED_NOW): TestClock {
  let current = new Date(start).getTime();
  return {
    now: () => new Date(current),
    set(at) {
      current = new Date(at).getTime();
    },
    advance({ days = 0, hours = 0, minutes = 0, seconds = 0 }) {
      current += (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
    },
  };
}
