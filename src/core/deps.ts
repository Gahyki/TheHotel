import type { HotelDb } from '../db/client.ts';
import { type Clock, systemClock } from './clock.ts';
import { type HotelSettings, resolveSettings } from './settings.ts';

/** What every service function receives first. Built once per process by the consumer. */
export interface HotelDeps {
  db: HotelDb;
  clock: Clock;
  settings: HotelSettings;
}

export function createHotelDeps(options: {
  db: HotelDb;
  clock?: Clock;
  settings?: Partial<HotelSettings>;
}): HotelDeps {
  return {
    db: options.db,
    clock: options.clock ?? systemClock,
    settings: resolveSettings(options.settings),
  };
}
