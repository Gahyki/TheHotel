import {
  getInventoryCalendar,
  listBookingsForAdmin,
  listPropertiesForAdmin,
  setInventory,
} from '../admin/services.ts';
import type { VerifiedAdmin } from '../admin/types.ts';
import {
  cancelBooking,
  checkInBooking,
  checkOutBooking,
  getBooking,
  markNoShow,
} from '../booking/lifecycle.ts';
import { placeBooking, retryPayment } from '../booking/place.ts';
import { toPublicBookingView } from '../booking/public-view.ts';
import type {
  BookingView,
  PaymentDeps,
  PlaceBookingResult,
  PublicBookingView,
} from '../booking/types.ts';
import { clientKeyFor, readClientIp } from '../core/client.ts';
import type { HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { BookingStatus, IsoDate, Locale } from '../core/types.ts';
import { parseStay } from '../dates/calendar.ts';
import { createHold, getHold, releaseHold } from '../inventory/holds.ts';
import { getPropertyCalendar } from '../search/calendar.ts';
import { listProperties } from '../search/list.ts';
import { getPropertyDetail, listReviews } from '../search/property.ts';
import { searchProperties } from '../search/search.ts';
import { findActiveProperty } from '../search/views.ts';
import { createHealthHandler } from './health.ts';
import { cancelInput, holdInput, inventoryInput, placeBookingInput, retryInput } from './inputs.ts';
import { type JsonObject, pathId, queryInteger, queryOccupancy, queryValue } from './parse.ts';
import type { BookingApiEvent, BookingApiOptions, GuestAccess } from './types.ts';

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface RouteContext {
  request: Request;
  query: URLSearchParams;
  params: Readonly<Record<string, string>>;
  locale: Locale;
  /** The JSON object body of a POST or PUT; `{}` otherwise. */
  body: JsonObject;
  /** The request's payment port, built only by the routes that pay or refund. */
  paymentDeps: () => PaymentDeps;
  /** Set under /admin, where every route passes requireAdmin before its handler runs. */
  admin: VerifiedAdmin | null;
  /** BookingApiOptions.guestAccess for this request: the id (lower case) or HOLD/BOOKING_NOT_FOUND. */
  owned: (access: GuestAccess) => Promise<string>;
}

export type RouteOutcome = Response | { status?: number; data: unknown; event?: BookingApiEvent };
type Handler = (context: RouteContext) => Promise<RouteOutcome>;
type AdminHandler = (context: RouteContext, admin: VerifiedAdmin) => Promise<RouteOutcome>;

export interface Route {
  segments: readonly string[];
  methods: Partial<Record<Method, Handler>>;
}

/** Every route under /admin needs an admin, whichever helper declared it. */
export function isAdminRoute(route: Route): boolean {
  return route.segments[0] === 'admin';
}

function route(path: string, methods: Partial<Record<Method, Handler>>): Route {
  return { segments: path.split('/').filter(Boolean), methods };
}

/** A route under /admin whose handlers get the VerifiedAdmin. */
function adminRoute(path: string, methods: Partial<Record<Method, AdminHandler>>): Route {
  const guarded: Partial<Record<Method, Handler>> = {};
  for (const [method, handler] of Object.entries(methods) as Array<[Method, AdminHandler]>) {
    guarded[method] = async (context) => {
      if (!context.admin) throw new HotelError('ADMIN_ACCESS_DENIED', 'Admin access denied');
      return handler(context, context.admin);
    };
  }
  return route(path, guarded);
}

const ok = (data: unknown, event?: BookingApiEvent) => ({ data, ...(event ? { event } : {}) });

function publicResult(result: PlaceBookingResult): PlaceBookingResult<PublicBookingView> {
  return {
    ...result,
    booking: toPublicBookingView(result.booking),
  } as PlaceBookingResult<PublicBookingView>;
}

const bookingChanged = (booking: Pick<BookingView, 'id' | 'holdId'>): BookingApiEvent => ({
  type: 'booking_changed',
  bookingId: booking.id,
  holdId: booking.holdId,
});

export function createRoutes(deps: HotelDeps, onError?: BookingApiOptions['onError']): Route[] {
  const health = createHealthHandler(deps, { onError });
  const staffAction =
    (
      action: (deps: HotelDeps, admin: VerifiedAdmin, bookingId: string) => Promise<BookingView>,
    ): AdminHandler =>
    async ({ params }, admin) => {
      const booking = await action(deps, admin, pathId(params.id ?? '', 'BOOKING_NOT_FOUND'));
      return ok(booking, bookingChanged(booking));
    };
  return [
    route('/health', { GET: async ({ request }) => health(request) }),
    route('/properties', {
      GET: async ({ query }) =>
        ok(
          await listProperties(deps, {
            region: queryValue(query, 'region'),
            area: queryValue(query, 'area'),
          }),
        ),
    }),
    route('/search', {
      GET: async ({ query }) =>
        ok(
          await searchProperties(deps, {
            region: queryValue(query, 'region'),
            area: queryValue(query, 'area'),
            stay: parseStay({
              checkIn: queryValue(query, 'checkIn'),
              checkOut: queryValue(query, 'checkOut'),
            }),
            occupancy: queryOccupancy(query),
            minTier: queryValue(query, 'minTier'),
          }),
        ),
    }),
    route('/properties/:slug', {
      GET: async ({ query, params }) => {
        const checkIn = queryValue(query, 'checkIn');
        const checkOut = queryValue(query, 'checkOut');
        const stay =
          checkIn === undefined && checkOut === undefined
            ? undefined
            : parseStay({ checkIn, checkOut });
        return ok(
          await getPropertyDetail(
            deps,
            { slug: params.slug ?? '' },
            { stay, occupancy: queryOccupancy(query) },
          ),
        );
      },
    }),
    route('/properties/:slug/reviews', {
      GET: async ({ query, params }) => {
        const property = await findActiveProperty(deps, { slug: params.slug ?? '' });
        return ok(
          await listReviews(deps, property.id, {
            limit: queryInteger(query, 'limit'),
            order: queryValue(query, 'order') as 'newest' | 'top' | undefined,
          }),
        );
      },
    }),
    route('/properties/:slug/calendar', {
      GET: async ({ query, params }) => {
        const property = await findActiveProperty(deps, { slug: params.slug ?? '' });
        return ok(
          await getPropertyCalendar(deps, {
            propertyId: property.id,
            from: (queryValue(query, 'from') ?? '') as IsoDate,
            to: (queryValue(query, 'to') ?? '') as IsoDate,
            occupancy: queryOccupancy(query),
          }),
        );
      },
    }),
    route('/holds', {
      POST: async ({ request, body }) => {
        const hold = await createHold(deps, {
          ...holdInput(body),
          clientKey: clientKeyFor(request.headers, deps.settings),
        });
        return { status: 201, ...ok(hold, { type: 'hold_created', holdId: hold.id }) };
      },
    }),
    route('/holds/:id', {
      GET: async ({ params, owned }) => {
        const id = pathId(params.id ?? '', 'HOLD_NOT_FOUND');
        return ok(await getHold(deps, await owned({ kind: 'hold', id, purpose: 'read' })));
      },
      DELETE: async ({ params, owned }) => {
        const id = pathId(params.id ?? '', 'HOLD_NOT_FOUND');
        const holdId = await owned({ kind: 'hold', id, purpose: 'release' });
        await releaseHold(deps, holdId, 'guest_abandoned');
        return ok({ holdId, status: 'released' }, { type: 'hold_released', holdId });
      },
    }),
    route('/bookings', {
      POST: async ({ request, body, locale, paymentDeps, owned }) => {
        const input = placeBookingInput(body, locale);
        const result = await placeBooking(paymentDeps(), {
          ...input,
          holdId: await owned({ kind: 'hold', id: input.holdId, purpose: 'book' }),
          clientIp: readClientIp(request.headers, deps.settings),
        });
        return ok(publicResult(result), bookingChanged(result.booking));
      },
    }),
    route('/bookings/:id/payment', {
      POST: async ({ request, body, params, paymentDeps, owned }) => {
        const id = pathId(params.id ?? '', 'BOOKING_NOT_FOUND');
        const input = retryInput(body);
        const purpose = !input.payment && input.providerReturn ? 'return' : 'pay';
        const bookingId = await owned({ kind: 'booking', id, purpose });
        const result = await retryPayment(paymentDeps(), {
          bookingId,
          ...input,
          clientIp: readClientIp(request.headers, deps.settings),
        });
        return ok(publicResult(result), bookingChanged(result.booking));
      },
    }),
    adminRoute('/admin/properties', {
      GET: async (_context, admin) => ok(await listPropertiesForAdmin(deps, admin)),
    }),
    adminRoute('/admin/bookings', {
      GET: async ({ query }, admin) => {
        const statuses = query
          .getAll('status')
          .flatMap((value) => value.split(','))
          .map((value) => value.trim())
          .filter(Boolean) as BookingStatus[];
        return ok(
          await listBookingsForAdmin(deps, admin, {
            propertyId: queryValue(query, 'propertyId'),
            statuses: statuses.length > 0 ? statuses : undefined,
            checkInFrom: queryValue(query, 'checkInFrom') as IsoDate | undefined,
            checkInTo: queryValue(query, 'checkInTo') as IsoDate | undefined,
            search: queryValue(query, 'search'),
            cursor: queryValue(query, 'cursor') ?? null,
            limit: queryInteger(query, 'limit'),
          }),
        );
      },
    }),
    adminRoute('/admin/bookings/:id', {
      GET: async ({ params }) =>
        ok(await getBooking(deps, pathId(params.id ?? '', 'BOOKING_NOT_FOUND'))),
    }),
    adminRoute('/admin/bookings/:id/cancel', {
      POST: async ({ params, body, paymentDeps }, admin) => {
        const bookingId = pathId(params.id ?? '', 'BOOKING_NOT_FOUND');
        const { reason } = cancelInput(body);
        const result = await cancelBooking(paymentDeps(), { bookingId, admin, reason });
        return ok(result, bookingChanged(result.booking));
      },
    }),
    adminRoute('/admin/bookings/:id/check-in', { POST: staffAction(checkInBooking) }),
    adminRoute('/admin/bookings/:id/check-out', { POST: staffAction(checkOutBooking) }),
    adminRoute('/admin/bookings/:id/no-show', { POST: staffAction(markNoShow) }),
    adminRoute('/admin/inventory', {
      GET: async ({ query }, admin) => {
        const roomTypeId = queryValue(query, 'roomTypeId');
        if (roomTypeId === undefined) {
          throw new HotelError('VALIDATION_FAILED', 'roomTypeId is required', {
            issues: [{ path: 'roomTypeId', code: 'VALIDATION_FAILED' }],
          });
        }
        return ok(
          await getInventoryCalendar(deps, admin, {
            roomTypeId,
            from: (queryValue(query, 'from') ?? '') as IsoDate,
            to: (queryValue(query, 'to') ?? '') as IsoDate,
          }),
        );
      },
      PUT: async ({ body }, admin) => ok(await setInventory(deps, admin, inventoryInput(body))),
    }),
  ];
}

/**
 * The route and its path parameters, or null when no route has this shape. One spelling per route:
 * no empty segment (`//`, a trailing `/`) and fixed segments as written, never percent-encoded;
 * only parameters are decoded.
 */
export function matchRoute(
  routes: readonly Route[],
  path: string,
): { route: Route; params: Record<string, string> } | null {
  const segments = path.split('/').slice(1);
  if (segments.includes('')) return null;
  for (const candidate of routes) {
    if (candidate.segments.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matches = candidate.segments.every((segment, index) => {
      const value = segments[index] as string;
      if (!segment.startsWith(':')) return segment === value;
      try {
        params[segment.slice(1)] = decodeURIComponent(value);
      } catch {
        return false;
      }
      return true;
    });
    if (matches) return { route: candidate, params };
  }
  return null;
}
