import type { HotelDeps } from '../core/deps.ts';
import { type FieldIssue, validationError } from '../core/errors.ts';
import type { IsoDate, Occupancy, Stay } from '../core/types.ts';
import { assertBookableStay, assertStayLength, parseStay } from '../dates/calendar.ts';
import { addressOf } from '../db/address.ts';
import { type JsonValue, textOf, textOrNull } from '../db/json.ts';
import { DEFAULT_OCCUPANCY, validateOccupancy } from './occupancy.ts';
import { findOffers } from './offers.ts';
import type {
  AmenityView,
  PropertyDetail,
  RatingSummary,
  ReviewView,
  RoomTypeView,
} from './types.ts';
import {
  compareText,
  findActiveProperty,
  isUuid,
  loadPlaces,
  loadReviewStats,
  photoView,
  placeView,
  ratingSummary,
  tierView,
} from './views.ts';

const MAX_REVIEWS = 100;
const DEFAULT_REVIEWS = 20;

/**
 * Throws PROPERTY_NOT_FOUND. Always includes nearby places; with a stay, live offers too, once the
 * stay is bookable in the property's zone (assertBookableStay).
 */
export async function getPropertyDetail(
  deps: HotelDeps,
  key: { slug: string } | { id: string },
  options: { stay?: Stay; occupancy?: Occupancy } = {},
): Promise<PropertyDetail> {
  let live: { stay: Stay; occupancy: Occupancy } | null = null;
  if (options.stay) {
    const stay = parseStay(options.stay);
    assertStayLength(stay, deps.settings);
    live = {
      stay,
      occupancy: validateOccupancy(options.occupancy ?? DEFAULT_OCCUPANCY, deps.settings),
    };
  }
  const property = await findActiveProperty(deps, key);
  if (live) {
    assertBookableStay(live.stay, {
      now: deps.clock.now(),
      timeZone: property.timezone,
      settings: deps.settings,
    });
  }
  const orm = deps.db.orm.public;
  const [places, tiers, roomTypes, amenityLinks, photos, nearby, stats, fees, offers] =
    await Promise.all([
      loadPlaces(deps.db),
      orm.RoomTier.where({ propertyId: property.id })
        .orderBy((tier) => tier.rank.asc())
        .all(),
      orm.RoomType.where({ propertyId: property.id, active: true })
        .include('tier')
        .include('amenities', (links) => links.include('amenity'))
        .include('photos', (list) =>
          list.orderBy([(photo) => photo.sortOrder.asc(), (photo) => photo.id.asc()]),
        )
        .all(),
      orm.PropertyAmenity.where({ propertyId: property.id }).include('amenity').all(),
      orm.Photo.where({ propertyId: property.id, roomTypeId: null })
        .orderBy([(photo) => photo.sortOrder.asc(), (photo) => photo.id.asc()])
        .all(),
      orm.NearbyPlace.where({ propertyId: property.id })
        .orderBy([(place) => place.sortOrder.asc(), (place) => place.code.asc()])
        .all(),
      loadReviewStats(deps.db, [property.id]),
      orm.PropertyFee.where({ propertyId: property.id })
        .orderBy((fee) => fee.code.asc())
        .all(),
      live ? findOffers(deps, { properties: [property], ...live }) : null,
    ]);
  const roomTypeViews = roomTypes
    .sort((a, b) => a.tier.rank - b.tier.rank || compareText(a.code, b.code))
    .map(
      (room): RoomTypeView => ({
        id: room.id,
        code: room.code,
        name: textOf(room.name),
        description: textOf(room.description),
        tier: tierView(room.tier),
        maxGuests: room.maxGuests,
        sizeSqm: room.sizeSqm,
        beds: {
          king: room.kingBeds,
          queen: room.queenBeds,
          double: room.doubleBeds,
          single: room.singleBeds,
          sofa: room.sofaBeds,
        },
        amenities: amenityViews(room.amenities.map((link) => link.amenity)),
        photos: room.photos.map(photoView),
      }),
    );
  return {
    id: property.id,
    slug: property.slug,
    name: textOf(property.name),
    tagline: textOf(property.tagline),
    description: textOf(property.description),
    region: placeView(places.region(property.region)),
    area: placeView(places.area(property.region, property.area)),
    address: addressOf(property),
    location: { latitude: property.latitude, longitude: property.longitude },
    timezone: property.timezone,
    checkInTime: property.checkInTime,
    checkOutTime: property.checkOutTime,
    currency: property.currency,
    tax: {
      name: textOf(property.taxName),
      basisPoints: property.taxBasisPoints,
      included: property.pricesIncludeTax,
    },
    fees: fees.map((fee) => ({
      code: fee.code,
      name: textOf(fee.name),
      kind: fee.kind,
      amount: fee.amount,
      taxable: fee.taxable,
    })),
    tiers: tiers.map(tierView),
    roomTypes: roomTypeViews,
    amenities: amenityViews(amenityLinks.map((link) => link.amenity)),
    photos: photos.map(photoView),
    nearby: nearby.map((place) => ({
      code: place.code,
      kind: place.kind,
      name: textOf(place.name),
      location: { latitude: place.latitude, longitude: place.longitude },
      minutes: place.minutes,
      mode: place.mode,
    })),
    rating: ratingSummary(stats.get(property.id)),
    offers: offers ? (offers.get(property.id) ?? []) : null,
  };
}

/** From stored reviews only; null when there are none. */
export async function getRatingSummary(
  deps: HotelDeps,
  propertyId: string,
): Promise<RatingSummary | null> {
  if (!isUuid(propertyId)) return null;
  const stats = await loadReviewStats(deps.db, [propertyId]);
  return ratingSummary(stats.get(propertyId));
}

/** Newest first; highest-rated first when `order` is 'top'. */
export async function listReviews(
  deps: HotelDeps,
  propertyId: string,
  options: { limit?: number; order?: 'newest' | 'top' } = {},
): Promise<ReviewView[]> {
  const limit = options.limit ?? DEFAULT_REVIEWS;
  const order = options.order ?? 'newest';
  const issues: FieldIssue[] = [];
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_REVIEWS) {
    issues.push({ path: 'limit', code: 'VALIDATION_FAILED' });
  }
  if (order !== 'newest' && order !== 'top')
    issues.push({ path: 'order', code: 'VALIDATION_FAILED' });
  if (issues.length > 0) throw validationError(issues);
  if (!isUuid(propertyId)) return [];
  const reviews = await deps.db.orm.public.Review.where({ propertyId })
    .orderBy(
      order === 'top'
        ? [
            (review) => review.rating.desc(),
            (review) => review.publishedAt.desc(),
            (review) => review.id.desc(),
          ]
        : [(review) => review.publishedAt.desc(), (review) => review.id.desc()],
    )
    .limit(limit)
    .all();
  return reviews.map((review) => ({
    id: review.id,
    source: review.source,
    rating: review.rating,
    locale: review.locale,
    title: review.title,
    body: review.body,
    bodyTranslations: textOrNull(review.bodyTranslations),
    authorDisplayName: review.authorDisplayName,
    authorCountry: review.authorCountry,
    stayedOn: review.stayedOn as IsoDate | null,
    publishedAt: review.publishedAt,
  }));
}

function amenityViews(
  amenities: ReadonlyArray<{ code: string; icon: string; name: JsonValue; sortOrder: number }>,
): AmenityView[] {
  return [...amenities]
    .sort((a, b) => a.sortOrder - b.sortOrder || compareText(a.code, b.code))
    .map((amenity) => ({ code: amenity.code, icon: amenity.icon, name: textOf(amenity.name) }));
}
