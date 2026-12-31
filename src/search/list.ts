import { optionalFilters } from '@prisma/orm-postgres/orm-client';
import type { HotelDeps } from '../core/deps.ts';
import { textOf } from '../db/json.ts';
import type { PropertyList, PropertyListQuery } from './types.ts';
import {
  assertPlaceFilter,
  byPlaceThenSlug,
  combineStats,
  loadCoverPhotos,
  loadPlaces,
  loadReviewStats,
  placeView,
  ratingSummary,
} from './views.ts';

/**
 * Active properties without a stay, optionally in one region or one area of a region (`area` needs
 * `region`, else VALIDATION_FAILED), with their region and area names, cover photo and rating, plus
 * the rating of all of them together (computed from data).
 */
export async function listProperties(
  deps: HotelDeps,
  query: PropertyListQuery = {},
): Promise<PropertyList> {
  const { region, area } = query;
  assertPlaceFilter({ region, area });
  const properties = await deps.db.orm.public.Property.where({ active: true })
    .with(optionalFilters({ region, area }))
    .all();
  const ids = properties.map((property) => property.id);
  const [places, covers, stats] = await Promise.all([
    loadPlaces(deps.db),
    loadCoverPhotos(deps.db, ids),
    loadReviewStats(deps.db, ids),
  ]);
  return {
    properties: properties.sort(byPlaceThenSlug(places)).map((property) => ({
      id: property.id,
      slug: property.slug,
      name: textOf(property.name),
      tagline: textOf(property.tagline),
      region: placeView(places.region(property.region)),
      area: placeView(places.area(property.region, property.area)),
      location: { latitude: property.latitude, longitude: property.longitude },
      timezone: property.timezone,
      currency: property.currency,
      photo: covers.get(property.id) ?? null,
      rating: ratingSummary(stats.get(property.id)),
    })),
    rating: ratingSummary(combineStats(ids.map((id) => stats.get(id)))),
  };
}
