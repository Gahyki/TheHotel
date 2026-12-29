import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { SearchQuery, SearchResult } from './types.ts';

/** Validates the stay (assertBookableStay) and occupancy; uses getAvailability and quoteRatePlan. */
export async function searchProperties(
  _deps: HotelDeps,
  _query: SearchQuery,
): Promise<SearchResult> {
  return notImplemented('searchProperties');
}
