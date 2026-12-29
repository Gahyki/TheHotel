import type { Clock } from '../core/clock.ts';
import { notImplemented } from '../core/errors.ts';
import type { HotelDb } from '../db/client.ts';
import type { PropertyFixture } from './fixtures.ts';

export interface DemoSeed {
  properties: PropertyFixture[];
}

/**
 * Deterministic demo data relative to `today` (Asia/Tokyo): several properties with different tier
 * ladders (Double King on top of each), amenities, photo metadata, SAMPLE reviews, inventory that
 * includes same-day rooms, fully booked nights and stays across 29 February 2028.
 */
export function buildDemoSeed(_options: { clock: Clock }): DemoSeed {
  return notImplemented('buildDemoSeed');
}

/** Writes buildDemoSeed into an empty database. Refuses (CONFLICT) if properties already exist. */
export async function seedDemoData(_db: HotelDb, _options: { clock: Clock }): Promise<DemoSeed> {
  return notImplemented('seedDemoData');
}
