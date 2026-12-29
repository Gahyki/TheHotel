import type { Clock } from '../core/clock.ts';
import { notImplemented } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import type { HotelDb } from '../db/client.ts';
import type { PropertyFixture } from './fixtures.ts';

export interface DemoSeedOptions {
  clock: Clock;
  /** The horizon the site runs with (settings.bookingHorizonDays); 540 by default. */
  bookingHorizonDays?: number;
}

export interface DemoSeed {
  /** Today in Asia/Tokyo by the clock; every seeded date is relative to it. */
  today: IsoDate;
  /**
   * nextLeapDay(today) when it is inside the horizon (2028-02-29 from 2026-12-29 under the defaults),
   * with stays across it seeded; null when the next 29 February is further away than the horizon.
   */
  leapDay: IsoDate | null;
  properties: PropertyFixture[];
}

/**
 * Deterministic demo data relative to today (Asia/Tokyo): several properties with different tier
 * ladders (Double King on top of each) in more than one region and area, amenities, photo metadata,
 * nearby places, SAMPLE reviews, inventory that includes same-day rooms, fully booked nights and
 * stays across the next 29 February inside the booking horizon. Built only from the /testing
 * fixture builders and inserters, which a site's own seed uses the same way.
 */
export function buildDemoSeed(_options: DemoSeedOptions): DemoSeed {
  return notImplemented('buildDemoSeed');
}

/** Writes buildDemoSeed into an empty database. Refuses (CONFLICT) if properties already exist. */
export async function seedDemoData(_db: HotelDb, _options: DemoSeedOptions): Promise<DemoSeed> {
  return notImplemented('seedDemoData');
}
