import type { AdminGuard } from '../admin/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import type { PaymentPort } from '../payments/port.ts';

export interface BookingApiOptions {
  deps: HotelDeps;
  /** Builds the payment port for one request; the consumer may read development-only test headers here. */
  payments: (request: Request) => PaymentPort;
  /** Fail-closed: without a guard every /admin request gets 403. */
  adminGuard?: AdminGuard;
  /** The prefix the consumer mounts the API under, e.g. '/api/hotel'. */
  basePath: string;
}

/**
 * Framework-neutral: standard Request in, standard Response out. In Next.js mount it in a
 * catch-all route handler: `export const GET = api.handle; export const POST = api.handle; ...`.
 *
 * Routes (relative to basePath; JSON bodies; locale from ?locale= or Accept-Language):
 *   GET    /health
 *   GET    /search?region&area&checkIn&checkOut&adults&children&rooms&minTier
 *   GET    /properties/:slug?checkIn&checkOut&adults&children&rooms
 *   GET    /properties/:slug/reviews?limit&order
 *   POST   /holds                         { ratePlanId, checkIn, checkOut, adults, children, rooms }
 *   GET    /holds/:id
 *   DELETE /holds/:id
 *   POST   /bookings                      { holdId, guest, payment, acceptTerms }
 *   POST   /bookings/:id/payment          { payment? }   (retry)
 *   GET    /admin/properties
 *   GET    /admin/bookings?propertyId&status&checkInFrom&checkInTo&search&cursor&limit
 *   GET    /admin/bookings/:id
 *   POST   /admin/bookings/:id/cancel     { reason? }
 *   POST   /admin/bookings/:id/check-in | /check-out | /no-show
 *   GET    /admin/inventory?roomTypeId&from&to
 *   PUT    /admin/inventory               { roomTypeId, from, to, total?, stopSell? }
 */
export interface BookingApi {
  /** A plain function (no `this`), so it can be exported as a route handler directly. */
  handle: (request: Request) => Promise<Response>;
}
