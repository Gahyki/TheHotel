import type { AdminGuard } from '../admin/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import type { PaymentPort } from '../payments/port.ts';

/** A write the API just committed; ids only, never guest details. */
export type BookingApiEvent =
  | { type: 'hold_created'; holdId: string }
  | { type: 'hold_released'; holdId: string }
  /** POST /bookings, POST /bookings/:id/payment and every admin booking action. */
  | { type: 'booking_changed'; bookingId: string; holdId: string };

/** The hold or booking a public route is about; the id is a uuid in lower case. */
export interface GuestAccess {
  kind: 'hold' | 'booking';
  id: string;
  /**
   * 'read' and 'release': GET and DELETE /holds/:id. 'book': POST /bookings. 'return': POST
   * /bookings/:id/payment with a non-empty providerReturn and no payment, which starts no attempt:
   * it stores the return on an open action (replacing a stored one only when that one still answers
   * action_required) and settles the open attempt as the resolver would. 'pay': any other POST
   * /bookings/:id/payment (a payment after a decline, or a check with neither field).
   */
  purpose: 'read' | 'release' | 'book' | 'pay' | 'return';
}

export interface BookingApiOptions {
  deps: HotelDeps;
  /** Builds the payment port for one request; the consumer may read development-only test headers here. */
  payments: (request: Request) => PaymentPort;
  /** Fail-closed: without a guard every /admin request gets 403. */
  adminGuard?: AdminGuard;
  /**
   * Asked after the route matched and its body was checked, before anything is loaded, for every
   * public route that names a hold or booking: GET and DELETE /holds/:id and POST /bookings (kind
   * 'hold', the body's holdId), and POST /bookings/:id/payment (kind 'booking'). False answers 404
   * HOLD_NOT_FOUND or BOOKING_NOT_FOUND, as for an id that does not exist. Bind these to the browser
   * that booked, e.g. true only for ids in an HttpOnly cookie set from onChange; a wallet may bring
   * the guest back in another browser, which only purpose 'return' can let in (docs/consuming.md).
   * There is no default: `() => true` leaves them open to anyone who has the id.
   */
  guestAccess: (access: GuestAccess, request: Request) => boolean | Promise<boolean>;
  /** The prefix the consumer mounts the API under, e.g. '/api/hotel'. */
  basePath: string;
  /**
   * Awaited after each successful write and before the response is returned, e.g. to schedule
   * deliverPendingMessages and resolvePendingPayments for the booking, or to set a cookie. Not called
   * for reads or refused requests. A throw or rejection is ignored (the write has already
   * committed), so the hook handles its own errors.
   */
  onChange?: (event: BookingApiEvent, request: Request) => void | Promise<void>;
  /**
   * Told every error the API answers 500 INTERNAL for (a database outage, a bug, a guestAccess or
   * payments factory that throws), with the request, before the response: the client sees nothing
   * of it, so log or report it here. A throw or rejection is ignored.
   */
  onError?: (error: unknown, request: Request) => void | Promise<void>;
}

/**
 * Framework-neutral: standard Request in, standard Response out. In Next.js mount it in a
 * catch-all route handler: `export const GET = api.handle; export const POST = api.handle; ...`.
 *
 * Every request:
 * - POST and PUT need `Content-Type: application/json` (else 415 UNSUPPORTED_MEDIA_TYPE), so a
 *   cross-site page cannot send them without a CORS preflight, which this API never grants.
 * - /admin routes go through requireAdmin (cross-site Sec-Fetch-Site, no guard or a null guard: 403).
 * - Routes that name a hold or booking go through guestAccess (false: 404).
 * - Paths match one spelling only: no empty segment and no percent-encoded fixed segment (else 404).
 * - POST /holds passes clientKeyFor(request.headers, deps.settings); bookings get readClientIp.
 * - Public routes never return contact details: bookings are toPublicBookingView.
 * - POST /bookings (same holdId) and POST /bookings/:id/payment are idempotent: a settled booking
 *   answers 'confirmed' or 'failed' from its state.
 *
 * Routes (relative to basePath; JSON bodies; locale from ?locale= or Accept-Language):
 *   GET    /health
 *   GET    /properties?region&area                                   -> PropertyList
 *   GET    /search?region&area&checkIn&checkOut&adults&children&rooms&minTier  (minTier: a tier id)
 *   GET    /properties/:slug?checkIn&checkOut&adults&children&rooms
 *   GET    /properties/:slug/reviews?limit&order
 *   GET    /properties/:slug/calendar?from&to&adults&children&rooms   -> PropertyCalendarNight[]
 *   POST   /holds                         { ratePlanId, checkIn, checkOut, adults, children, rooms }
 *   GET    /holds/:id
 *   DELETE /holds/:id
 *   POST   /bookings                      { holdId, guest, payment, acceptTerms }  -> public result
 *   POST   /bookings/:id/payment          { payment?, providerReturn? }  -> public result
 *          (a retry, or the guest's return from a wallet: providerReturn is the provider's query
 *          as string pairs, at most 20, names up to 64 and values up to 2,048 characters)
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
