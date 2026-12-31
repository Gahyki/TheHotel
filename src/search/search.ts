import { optionalFilters } from '@prisma/orm-postgres/orm-client';
import type { HotelDeps } from '../core/deps.ts';
import { type HotelError, isHotelError, validationError } from '../core/errors.ts';
import { isCurrencyCode } from '../core/money.ts';
import type { TierPlace } from '../core/tiers.ts';
import { assertBookableStay, assertStayLength, isTimeZone, parseStay } from '../dates/calendar.ts';
import { textOf } from '../db/json.ts';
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
 * Validates the stay and occupancy; uses getAvailability and quoteRatePlan. Each property judges
 * the stay in its own zone (assertBookableStay): one where check-in is already past or beyond the
 * horizon is left out, and when that leaves none of the matching properties the first refusal is
 * thrown (STAY_IN_PAST, STAY_TOO_FAR_AHEAD). A property whose stored zone or currency Intl does not
 * know is left out too (a server fault in its data, like a plan with bad cancellation rules), so
 * one misconfigured property never fails the search for the others. An area code is unique only
 * within its region, so `area` needs `region` (else VALIDATION_FAILED), and minTier must be the id
 * of a tier (else VALIDATION_FAILED).
 */
export async function searchProperties(deps: HotelDeps, query: SearchQuery): Promise<SearchResult> {
  const stay = parseStay(query.stay ?? {});
  assertStayLength(stay, deps.settings);
  const occupancy = validateOccupancy(query.occupancy, deps.settings);
  const { region, area, minTier } = query;
  assertPlaceFilter({ region, area });
  const min = minTier === undefined ? undefined : await findMinTier(deps, minTier);
  const candidates = await deps.db.orm.public.Property.where({ active: true })
    .with(optionalFilters({ region, area }))
    .all();
  const now = deps.clock.now();
  const refusals: HotelError[] = [];
  const properties = candidates.filter((property) => {
    if (!isTimeZone(property.timezone) || !isCurrencyCode(property.currency)) return false;
    try {
      assertBookableStay(stay, { now, timeZone: property.timezone, settings: deps.settings });
      return true;
    } catch (error) {
      if (!isHotelError(error)) throw error;
      refusals.push(error);
      return false;
    }
  });
  if (properties.length === 0 && refusals[0]) throw refusals[0];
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
      name: textOf(property.name),
      tagline: textOf(property.tagline),
      region: placeView(places.region(property.region)),
      area: placeView(places.area(property.region, property.area)),
      rating: ratingSummary(stats.get(property.id)),
      photo: covers.get(property.id) ?? null,
      currency: property.currency,
      fromTotal: Math.min(
        ...propertyOffers.flatMap((offer) => offer.ratePlans.map((plan) => plan.quote.total)),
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
