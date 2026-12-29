import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { Occupancy, Stay } from '../core/types.ts';
import type { PropertyDetail, RatingSummary, ReviewView } from './types.ts';

/** Throws PROPERTY_NOT_FOUND. Always includes nearby places; with a stay, live offers too. */
export async function getPropertyDetail(
  _deps: HotelDeps,
  _key: { slug: string } | { id: string },
  _options?: { stay?: Stay; occupancy?: Occupancy },
): Promise<PropertyDetail> {
  return notImplemented('getPropertyDetail');
}

/** From stored reviews only; null when there are none. */
export async function getRatingSummary(
  _deps: HotelDeps,
  _propertyId: string,
): Promise<RatingSummary | null> {
  return notImplemented('getRatingSummary');
}

/** Newest first; highest-rated first when `order` is 'top'. */
export async function listReviews(
  _deps: HotelDeps,
  _propertyId: string,
  _options?: { limit?: number; order?: 'newest' | 'top' },
): Promise<ReviewView[]> {
  return notImplemented('listReviews');
}
