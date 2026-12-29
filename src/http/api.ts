import { notImplemented } from '../core/errors.ts';
import type { BookingApi, BookingApiOptions } from './types.ts';

/** Routes and request rules are listed on BookingApi. Unknown paths: 404 JSON; wrong method: 405. */
export function createBookingApi(_options: BookingApiOptions): BookingApi {
  return notImplemented('createBookingApi');
}
