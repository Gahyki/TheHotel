import { optionalFilters } from '@prisma/orm-postgres/orm-client';
import type { HotelDeps } from '../core/deps.ts';
import { validationError } from '../core/errors.ts';
import type { TierPlace } from '../core/tiers.ts';
import { assertBookableStay, parseStay } from '../dates/calendar.ts';
import { validateOccupancy } from './occupancy.ts';
import { findOffers } from './offers.ts';
import type { PropertySearchHit, SearchQuery, SearchResult } from './types.ts';
import {
  assertPlaceFilter,
  byPlaceThenSlug,
  isUuid,
  loadCoverPhotos,
  loadPlaces,
  loadReviewStats,
  placeView,
  ratingSummary,
} from './views.ts';

/**
 * Validates the stay (assertBookableStay) and occupancy; uses getAvailability and quoteRatePlan. An
 * area code is unique only within its region, so `area` needs `region` (else VALIDATION_FAILED), and
 * minTier must be the id of a tier (else VALIDATION_FAILED).
 */
export async function searchProperties(deps: HotelDeps, query: SearchQuery): Promise<SearchResult> {
  const stay = parseStay(query.stay ?? {});
  assertBookableStay(stay, { now: deps.clock.now(), settings: deps.settings });
  const occupancy = validateOccupancy(query.occupancy, deps.settings);
  const { region, area, minTier } = query;
  assertPlaceFilter({ region, area });
  const min = minTier === undefined ? undefined : await findMinTier(deps, minTier);
  const properties = await deps.db.orm.public.Property.where({ active: true })
    .with(optionalFilters({ region, area }))
    .all();
  const offers = await findOffers(deps, { properties, stay, occupancy, minTier: min });
  const matching = properties.filter((property) => offers.has(property.id));
  const ids = matching.map((property) => property.id);
  const [places, covers, stats] = await Promise.all([
    loadPlaces(deps.db),
    loadCoverPhotos(deps.db, ids),
    loadReviewStats(deps.db, ids),
  ]);
  const hits = matching.sort(byPlaceThenSlug(places)).map((property): PropertySearchHit => {
    const propertyOffers = offers.get(property.id) ?? [];
    return {
      propertyId: property.id,
      slug: property.slug,
      name: property.name,
      tagline: property.tagline,
      region: placeView(places.region(property.region)),
      area: placeView(places.area(property.region, property.area)),
      rating: ratingSummary(stats.get(property.id)),
      photo: covers.get(property.id) ?? null,
      fromTotalYen: Math.min(
        ...propertyOffers.flatMap((offer) => offer.ratePlans.map((plan) => plan.quote.totalYen)),
      ),
      offers: propertyOffers,
    };
  });
  return { stay, occupancy, hits };
}

/** The tier minTier names, by id; VALIDATION_FAILED (issue on minTier) for an unknown one. */
async function findMinTier(deps: HotelDeps, id: unknown): Promise<TierPlace> {
  const tier = isUuid(id)
    ? await deps.db.orm.public.RoomTier.where({ id }).select('propertyId', 'rank', 'kind').first()
    : null;
  if (!tier) throw validationError([{ path: 'minTier', code: 'VALIDATION_FAILED' }]);
  return tier;
}
