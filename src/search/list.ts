import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { PropertyList, PropertyListQuery } from './types.ts';

/**
 * Active properties without a stay, optionally in one region or area, with their region and area
 * names, cover photo and rating, plus the rating of all of them together (computed from data).
 */
export async function listProperties(
  _deps: HotelDeps,
  _query?: PropertyListQuery,
): Promise<PropertyList> {
  return notImplemented('listProperties');
}
