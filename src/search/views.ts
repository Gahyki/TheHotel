import type { HotelDeps } from '../core/deps.ts';
import { type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import type { TierKind } from '../core/types.ts';
import type { HotelQueryable } from '../db/client.ts';
import { type JsonValue, textOf } from '../db/json.ts';
import type { PhotoView, PlaceView, RatingSummary, TierView } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids are uuids; anything else matches no row (and would be a cast error in Postgres). */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

const LONE_SURROGATE = /[\ud800-\udfff]/u;

/** False for text Postgres refuses: U+0000 (text and jsonb) or a lone surrogate (jsonb). */
export function isStorableText(value: string): boolean {
  return !value.includes('\u0000') && !LONE_SURROGATE.test(value);
}

/** At most `max` Unicode characters (an emoji counts once), all of which Postgres can store. */
export function isStorableWithin(value: string, max: number): boolean {
  let count = 0;
  for (const _ of value) count += 1;
  return count <= max && isStorableText(value);
}

/** VALIDATION_FAILED for a region or area Postgres cannot compare, or an area without its region. */
export function assertPlaceFilter(filter: { region?: string; area?: string }): void {
  const { region, area } = filter;
  const issues: FieldIssue[] = [];
  if (region !== undefined && !isStorableText(region)) {
    issues.push({ path: 'region', code: 'VALIDATION_FAILED' });
  }
  if (area !== undefined && (region === undefined || !isStorableText(area))) {
    issues.push({ path: 'area', code: 'VALIDATION_FAILED' });
  }
  if (issues.length > 0) throw validationError(issues, 'Invalid region or area');
}

export function tierView(tier: {
  id: string;
  kind: TierKind;
  rank: number;
  code: string;
  name: JsonValue;
}): TierView {
  return {
    id: tier.id,
    kind: tier.kind,
    rank: tier.rank,
    code: tier.code,
    name: textOf(tier.name),
  };
}

export function photoView(photo: {
  src: string;
  width: number;
  height: number;
  alt: JsonValue;
}): PhotoView {
  return { src: photo.src, width: photo.width, height: photo.height, alt: textOf(photo.alt) };
}

export interface Places {
  region(code: string): PlaceView & { sortOrder: number };
  area(regionCode: string, code: string): PlaceView & { sortOrder: number };
}

/** Every region and area (small tables), for names and sort orders. */
export async function loadPlaces(db: HotelQueryable): Promise<Places> {
  const [regions, areas] = await Promise.all([
    db.orm.public.Region.all(),
    db.orm.public.Area.all(),
  ]);
  const regionByCode = new Map(regions.map((region) => [region.code, region]));
  const areaByKey = new Map(areas.map((area) => [`${area.regionCode}/${area.code}`, area]));
  const found = <T extends { code: string; name: JsonValue; sortOrder: number }>(
    row: T | undefined,
    what: string,
  ) => {
    if (!row) throw new Error(`missing ${what}`);
    return { code: row.code, name: textOf(row.name), sortOrder: row.sortOrder };
  };
  return {
    region: (code) => found(regionByCode.get(code), `region ${code}`),
    area: (regionCode, code) => found(areaByKey.get(`${regionCode}/${code}`), `area ${code}`),
  };
}

export function placeView(place: PlaceView): PlaceView {
  return { code: place.code, name: place.name };
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Region sort order, then area sort order, then slug. */
export function byPlaceThenSlug<T extends { region: string; area: string; slug: string }>(
  places: Places,
): (a: T, b: T) => number {
  return (a, b) =>
    places.region(a.region).sortOrder - places.region(b.region).sortOrder ||
    places.area(a.region, a.area).sortOrder - places.area(b.region, b.area).sortOrder ||
    compareText(a.slug, b.slug);
}

export interface ReviewStats {
  count: number;
  sum: number;
  samples: number;
}

/** Mean of every counted review, one decimal; null without reviews. */
export function ratingSummary(stats: ReviewStats | undefined): RatingSummary | null {
  if (!stats || stats.count === 0) return null;
  return {
    average: Math.round((stats.sum * 10) / stats.count) / 10,
    count: stats.count,
    includesSamples: stats.samples > 0,
  };
}

export function combineStats(all: Iterable<ReviewStats | undefined>): ReviewStats {
  const total = { count: 0, sum: 0, samples: 0 };
  for (const stats of all) {
    if (!stats) continue;
    total.count += stats.count;
    total.sum += stats.sum;
    total.samples += stats.samples;
  }
  return total;
}

/** Review count, rating sum and sample count per property, from stored reviews. */
export async function loadReviewStats(
  db: HotelQueryable,
  propertyIds: readonly string[],
): Promise<Map<string, ReviewStats>> {
  const stats = new Map<string, ReviewStats>();
  if (propertyIds.length === 0) return stats;
  const ids = [...propertyIds];
  const [totals, samples] = await Promise.all([
    db.orm.public.Review.where((review) => review.propertyId.in(ids))
      .groupBy('propertyId')
      .aggregate((aggregate) => ({ count: aggregate.count(), sum: aggregate.sum('rating') })),
    db.orm.public.Review.where((review) => review.propertyId.in(ids))
      .where({ source: 'sample' })
      .groupBy('propertyId')
      .aggregate((aggregate) => ({ count: aggregate.count() })),
  ]);
  const sampleCount = new Map(samples.map((row) => [row.propertyId, row.count]));
  for (const row of totals) {
    stats.set(row.propertyId, {
      count: row.count,
      sum: row.sum ?? 0,
      samples: sampleCount.get(row.propertyId) ?? 0,
    });
  }
  return stats;
}

/** The cover of each property: its own photo (no room type) with the lowest sortOrder. */
export async function loadCoverPhotos(
  db: HotelQueryable,
  propertyIds: readonly string[],
): Promise<Map<string, PhotoView>> {
  const covers = new Map<string, PhotoView>();
  if (propertyIds.length === 0) return covers;
  const ids = [...propertyIds];
  const photos = await db.orm.public.Photo.where((photo) => photo.propertyId.in(ids))
    .where({ roomTypeId: null })
    .orderBy([(photo) => photo.sortOrder.asc(), (photo) => photo.id.asc()])
    .all();
  for (const photo of photos) {
    if (!covers.has(photo.propertyId)) covers.set(photo.propertyId, photoView(photo));
  }
  return covers;
}

/** PROPERTY_NOT_FOUND unless an active property has this slug or id. */
export async function findActiveProperty(
  deps: Pick<HotelDeps, 'db'>,
  key: { slug: string } | { id: string },
) {
  const orm = deps.db.orm.public;
  const property =
    'slug' in key
      ? typeof key.slug === 'string' && isStorableText(key.slug)
        ? await orm.Property.where({ slug: key.slug, active: true }).first()
        : null
      : isUuid(key.id)
        ? await orm.Property.where({ id: key.id, active: true }).first()
        : null;
  if (!property) throw new HotelError('PROPERTY_NOT_FOUND', 'Property not found', { ...key });
  return property;
}
