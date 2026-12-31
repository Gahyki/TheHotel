import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminGuard } from '../admin/types.ts';
import type { BookingView, PlaceBookingResult } from '../booking/types.ts';
import { createHotelDeps } from '../core/deps.ts';
import type { ErrorCode } from '../core/errors.ts';
import { HotelError } from '../core/errors.ts';
import type { HotelDb } from '../db/client.ts';
import { i18nFor } from '../i18n/i18n.ts';
import type { PaymentPort } from '../payments/port.ts';
import { createTestClock } from '../testing/clock.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { createBookingApi } from './api.ts';
import { createRoutes, isAdminRoute, type Method } from './routes.ts';
import type { BookingApiEvent, BookingApiOptions } from './types.ts';

vi.mock('../search/list.ts', () => ({ listProperties: vi.fn() }));
vi.mock('../search/search.ts', () => ({ searchProperties: vi.fn() }));
vi.mock('../search/property.ts', () => ({
  getPropertyDetail: vi.fn(),
  getRatingSummary: vi.fn(),
  listReviews: vi.fn(),
}));
vi.mock('../search/calendar.ts', () => ({ getPropertyCalendar: vi.fn() }));
vi.mock('../search/views.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../search/views.ts')>()),
  findActiveProperty: vi.fn(),
}));
vi.mock('../inventory/holds.ts', () => ({
  createHold: vi.fn(),
  getHold: vi.fn(),
  releaseHold: vi.fn(),
  sweepExpiredHolds: vi.fn(),
}));
vi.mock('../booking/place.ts', () => ({
  placeBooking: vi.fn(),
  retryPayment: vi.fn(),
  resolvePendingPayments: vi.fn(),
}));
vi.mock('../booking/lifecycle.ts', () => ({
  cancelBooking: vi.fn(),
  checkInBooking: vi.fn(),
  checkOutBooking: vi.fn(),
  findBookingByReference: vi.fn(),
  getBooking: vi.fn(),
  markNoShow: vi.fn(),
  previewCancellation: vi.fn(),
}));
vi.mock('../admin/services.ts', () => ({
  getInventoryCalendar: vi.fn(),
  listBookingsForAdmin: vi.fn(),
  listPropertiesForAdmin: vi.fn(),
  setInventory: vi.fn(),
}));

const admin = await import('../admin/services.ts');
const lifecycle = await import('../booking/lifecycle.ts');
const place = await import('../booking/place.ts');
const holds = await import('../inventory/holds.ts');
const calendar = await import('../search/calendar.ts');
const list = await import('../search/list.ts');
const property = await import('../search/property.ts');
const search = await import('../search/search.ts');
const views = await import('../search/views.ts');

const SECRET = 'test-client-key-secret-0123456789abcdef';
const HOLD_ID = '00000000-0000-4000-800b-000000000001';
const BOOKING_ID = '00000000-0000-4000-800c-000000000001';
const RATE_PLAN_ID = '00000000-0000-4000-8004-000000000001';
const PROPERTY_ID = '00000000-0000-4000-8001-000000000001';
const BASE = 'http://127.0.0.1:4761/api/hotel';

const fakeDb = {
  orm: { public: { Property: { aggregate: async () => ({ properties: 3 }) } } },
} as unknown as HotelDb;
const deps = createHotelDeps({
  db: fakeDb,
  clock: createTestClock(),
  settings: { ...TEST_SETTINGS, clientIpHeader: 'x-client-ip', clientKeySecret: SECRET },
});
const errorMessage = (code: ErrorCode, locale: string) =>
  i18nFor(deps.settings).errorMessage(code, locale);
const port = { name: 'port' } as unknown as PaymentPort;
const allowAll: AdminGuard = () => ({ id: 'staff-1', displayName: 'Staff' });

const bookingView = {
  id: BOOKING_ID,
  reference: 'ABCDE12345',
  status: 'confirmed',
  holdId: HOLD_ID,
  guestProfileId: '00000000-0000-4000-800a-000000000001',
  guest: {
    givenName: '美玲',
    familyName: '林',
    givenNameLatin: 'Meiling',
    familyNameLatin: 'Lin',
    email: 'lin.meiling@example.com',
    phoneE164: '+886912345678',
  },
  specialRequests: 'Late arrival',
  payment: { method: 'card', paidAmount: 50_000, refundedAmount: 0, declines: 0, attempts: [] },
} as unknown as BookingView;

function api(options: Partial<BookingApiOptions> = {}) {
  return createBookingApi({
    deps,
    payments: () => port,
    basePath: '/api/hotel',
    adminGuard: allowAll,
    guestAccess: () => true,
    ...options,
  });
}

function get(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, { headers });
}

function send(
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function json(response: Response) {
  return (await response.json()) as {
    data?: unknown;
    error?: { code: string; message: string; details: Record<string, unknown> };
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(views.findActiveProperty).mockResolvedValue({ id: PROPERTY_ID } as never);
});

describe('routing and envelopes', () => {
  it('is a plain function and answers reads with the data envelope', async () => {
    vi.mocked(list.listProperties).mockResolvedValue({ properties: [], rating: null });
    const { handle } = api();
    const response = await handle(get('/properties?region=example-coast&area=example-bay'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await json(response)).toEqual({ data: { properties: [], rating: null } });
    expect(list.listProperties).toHaveBeenCalledWith(deps, {
      region: 'example-coast',
      area: 'example-bay',
    });
  });

  it('serves health from the database', async () => {
    const response = await api().handle(get('/health'));
    expect(response.status).toBe(200);
    expect((await json(response)).data).toMatchObject({ ok: true, properties: 3 });
  });

  it('answers 404 outside the routes and the base path, and 405 with Allow for a wrong method', async () => {
    const { handle } = api();
    for (const url of [
      `${BASE}/nowhere`,
      `${BASE}/`,
      'http://127.0.0.1:4761/api/hotelx/properties',
      'http://127.0.0.1:4761/properties',
    ]) {
      const response = await handle(new Request(url));
      expect(response.status).toBe(404);
      expect((await json(response)).error).toEqual({
        code: 'NOT_FOUND',
        message: 'Not found',
        details: {},
      });
    }
    const wrong = await handle(new Request(`${BASE}/holds/${HOLD_ID}`, { method: 'PUT' }));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('GET, DELETE');
    expect((await json(wrong)).error?.code).toBe('METHOD_NOT_ALLOWED');
  });

  it('matches one spelling of each path: no empty segment, no encoded fixed segment', async () => {
    vi.mocked(holds.getHold).mockResolvedValue({ id: HOLD_ID } as never);
    vi.mocked(place.retryPayment).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    const { handle } = api();
    for (const path of [
      `//holds/${HOLD_ID}`,
      `/holds/${HOLD_ID}/`,
      `/holds//${HOLD_ID}`,
      `/%68olds/${HOLD_ID}`,
      `/%68%6Flds/${HOLD_ID}`,
      `/HOLDS/${HOLD_ID}`,
    ]) {
      const response = await handle(get(path));
      expect([path, (await json(response)).error?.code]).toEqual([path, 'NOT_FOUND']);
    }
    for (const path of ['/%62ookings', `/bookings/${BOOKING_ID}/pa%79ment`]) {
      const response = await handle(send('POST', path, {}));
      expect([path, (await json(response)).error?.code]).toEqual([path, 'NOT_FOUND']);
    }
    expect(holds.getHold).not.toHaveBeenCalled();
    expect(place.placeBooking).not.toHaveBeenCalled();
    expect(place.retryPayment).not.toHaveBeenCalled();
    expect((await handle(get(`/holds/${HOLD_ID}`))).status).toBe(200);
    expect(holds.getHold).toHaveBeenCalledWith(deps, HOLD_ID);
  });

  it('decodes path parameters only', async () => {
    vi.mocked(property.getPropertyDetail).mockResolvedValue({} as never);
    await api().handle(get('/properties/%E3%81%82-stay'));
    expect(vi.mocked(property.getPropertyDetail).mock.calls[0]?.[1]).toEqual({ slug: 'あ-stay' });
    expect((await json(await api().handle(get('/properties/%E3')))).error?.code).toBe('NOT_FOUND');
  });

  it('accepts a base path written with a trailing slash', async () => {
    vi.mocked(list.listProperties).mockResolvedValue({ properties: [], rating: null });
    const response = await api({ basePath: '/api/hotel/' }).handle(get('/properties'));
    expect(response.status).toBe(200);
  });

  it('passes the search query on: dates, occupancy with defaults and the minimum tier', async () => {
    const TIER = '00000000-0000-4000-8002-000000001001';
    vi.mocked(search.searchProperties).mockResolvedValue({ hits: [] } as never);
    const response = await api().handle(
      get(
        `/search?region=example-coast&checkIn=2028-02-28&checkOut=2028-03-01&adults=3&minTier=${TIER}`,
      ),
    );
    expect(response.status).toBe(200);
    expect(search.searchProperties).toHaveBeenCalledWith(deps, {
      region: 'example-coast',
      area: undefined,
      stay: { checkIn: '2028-02-28', checkOut: '2028-03-01' },
      occupancy: { adults: 3, children: 0, rooms: 1 },
      minTier: TIER,
    });
  });

  it('refuses an invalid stay before searching', async () => {
    const response = await api().handle(get('/search?checkIn=2027-02-29&checkOut=2027-03-02'));
    expect(response.status).toBe(400);
    expect((await json(response)).error?.code).toBe('DATE_INVALID');
    const backwards = await api().handle(get('/search?checkIn=2028-03-02&checkOut=2028-03-01'));
    expect((await json(backwards)).error?.code).toBe('STAY_CHECKOUT_NOT_AFTER_CHECKIN');
    expect(search.searchProperties).not.toHaveBeenCalled();
  });

  it('gives a property page live offers only when dates are asked for', async () => {
    vi.mocked(property.getPropertyDetail).mockResolvedValue({ slug: 'a' } as never);
    const { handle } = api();
    await handle(get('/properties/example-bay-suites'));
    expect(property.getPropertyDetail).toHaveBeenLastCalledWith(
      deps,
      { slug: 'example-bay-suites' },
      { stay: undefined, occupancy: { adults: 2, children: 0, rooms: 1 } },
    );
    await handle(
      get(
        '/properties/example-bay-suites?checkIn=2028-02-28&checkOut=2028-03-01&rooms=2&children=1',
      ),
    );
    expect(property.getPropertyDetail).toHaveBeenLastCalledWith(
      deps,
      { slug: 'example-bay-suites' },
      {
        stay: { checkIn: '2028-02-28', checkOut: '2028-03-01' },
        occupancy: { adults: 2, children: 1, rooms: 2 },
      },
    );
    const half = await handle(get('/properties/example-bay-suites?checkIn=2028-02-28'));
    expect(half.status).toBe(400);
  });

  it('serves reviews and the calendar of the property the slug names', async () => {
    vi.mocked(property.listReviews).mockResolvedValue([]);
    vi.mocked(calendar.getPropertyCalendar).mockResolvedValue([
      {
        date: '2028-02-29',
        roomTypeIds: ['r1'],
        fromNightly: 30_000,
        fromNightlyTax: 3_000,
        taxIncluded: false,
      } as never,
    ]);
    const { handle } = api();
    const reviews = await handle(get('/properties/example-bay-suites/reviews?limit=5&order=top'));
    expect(await json(reviews)).toEqual({ data: [] });
    expect(views.findActiveProperty).toHaveBeenCalledWith(deps, { slug: 'example-bay-suites' });
    expect(property.listReviews).toHaveBeenCalledWith(deps, PROPERTY_ID, {
      limit: 5,
      order: 'top',
    });
    const nights = await handle(
      get('/properties/example-bay-suites/calendar?from=2028-02-01&to=2028-03-01&adults=1'),
    );
    expect(nights.status).toBe(200);
    expect(await json(nights)).toEqual({
      data: [
        {
          date: '2028-02-29',
          roomTypeIds: ['r1'],
          fromNightly: 30_000,
          fromNightlyTax: 3_000,
          taxIncluded: false,
        },
      ],
    });
    expect(calendar.getPropertyCalendar).toHaveBeenCalledWith(deps, {
      propertyId: PROPERTY_ID,
      from: '2028-02-01',
      to: '2028-03-01',
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
  });

  it('answers a missing property with 404 and its code', async () => {
    vi.mocked(views.findActiveProperty).mockRejectedValue(new HotelError('PROPERTY_NOT_FOUND'));
    const response = await api().handle(
      get('/properties/none/calendar?from=2028-02-01&to=2028-02-02'),
    );
    expect(response.status).toBe(404);
    expect((await json(response)).error?.code).toBe('PROPERTY_NOT_FOUND');
  });

  it('treats a path id that is not a uuid as not found, without asking the service', async () => {
    const response = await api().handle(get('/holds/not-a-uuid'));
    expect(response.status).toBe(404);
    expect((await json(response)).error?.code).toBe('HOLD_NOT_FOUND');
    expect(holds.getHold).not.toHaveBeenCalled();
  });

  it('hides the message and details of unknown errors', async () => {
    vi.mocked(holds.getHold).mockRejectedValue(new Error('connection to 10.0.0.1 failed'));
    const response = await api().handle(get(`/holds/${HOLD_ID}`));
    expect(response.status).toBe(500);
    expect((await json(response)).error).toEqual({
      code: 'INTERNAL',
      message: errorMessage('INTERNAL', 'en'),
      details: {},
    });
    const korean = await api().handle(get(`/holds/${HOLD_ID}?locale=ko`));
    expect((await json(korean)).error).toEqual({
      code: 'INTERNAL',
      message: errorMessage('INTERNAL', 'ko'),
      details: {},
    });
  });

  it('tells onError every error it answers 500 for, with the request, and no other', async () => {
    const cause = new Error('connection to 10.0.0.1 failed');
    const onError = vi.fn();
    vi.mocked(holds.getHold).mockRejectedValueOnce(cause);
    const request = get(`/holds/${HOLD_ID}`);
    expect((await api({ onError }).handle(request)).status).toBe(500);
    expect(onError).toHaveBeenCalledExactlyOnceWith(cause, request);
    const internal = new HotelError('INTERNAL', 'invariant broken');
    vi.mocked(holds.getHold).mockRejectedValueOnce(internal);
    await api({ onError }).handle(get(`/holds/${HOLD_ID}`));
    expect(onError).toHaveBeenLastCalledWith(internal, expect.any(Request));
    onError.mockClear();
    vi.mocked(holds.getHold).mockRejectedValueOnce(new HotelError('HOLD_NOT_FOUND', 'gone'));
    expect((await api({ onError }).handle(get(`/holds/${HOLD_ID}`))).status).toBe(404);
    expect((await api({ onError }).handle(get('/nope'))).status).toBe(404);
    expect(onError).not.toHaveBeenCalled();
    // A hook that throws or rejects changes nothing.
    for (const failing of [
      () => {
        throw new Error('logger down');
      },
      () => Promise.reject(new Error('x')),
    ]) {
      vi.mocked(holds.getHold).mockRejectedValueOnce(cause);
      const response = await api({ onError: failing }).handle(get(`/holds/${HOLD_ID}`));
      expect([response.status, (await json(response)).error?.code]).toEqual([500, 'INTERNAL']);
    }
  });

  it('tells onError a failing health check', async () => {
    const onError = vi.fn();
    const down = new Error('database down');
    const broken = createHotelDeps({
      db: { orm: { public: { Property: { aggregate: () => Promise.reject(down) } } } } as never,
      settings: { ...TEST_SETTINGS },
    });
    const request = get('/health');
    const response = await createBookingApi({
      deps: broken,
      payments: () => port,
      basePath: '/api/hotel',
      guestAccess: () => true,
      onError,
    }).handle(request);
    expect(response.status).toBe(500);
    expect(onError).toHaveBeenCalledExactlyOnceWith(down, request);
  });
});

describe('locale', () => {
  it('translates error messages by ?locale=, else Accept-Language', async () => {
    vi.mocked(holds.getHold).mockRejectedValue(new HotelError('HOLD_NOT_FOUND', 'Hold not found'));
    const { handle } = api();
    const message = async (path: string, headers: Record<string, string> = {}) =>
      (await json(await handle(get(path, headers)))).error?.message;
    expect(await message(`/holds/${HOLD_ID}?locale=ja`, { 'accept-language': 'ko' })).toBe(
      errorMessage('HOLD_NOT_FOUND', 'ja'),
    );
    expect(await message(`/holds/${HOLD_ID}`, { 'accept-language': 'zh-Hant-TW,en;q=0.5' })).toBe(
      errorMessage('HOLD_NOT_FOUND', 'zh-TW'),
    );
    // A locale the site does not offer is ignored; one it offers without a catalog falls back.
    expect(await message(`/holds/${HOLD_ID}?locale=de`, { 'accept-language': 'ko' })).toBe(
      errorMessage('HOLD_NOT_FOUND', 'ko'),
    );
    expect(await message(`/holds/${HOLD_ID}?locale=fr`)).toBe(errorMessage('HOLD_NOT_FOUND', 'en'));
    expect(await message(`/holds/${HOLD_ID}`)).toBe(errorMessage('HOLD_NOT_FOUND', 'en'));
    expect(
      new Set(['ja', 'zh-TW', 'ko', 'en'].map((l) => errorMessage('HOLD_NOT_FOUND', l))).size,
    ).toBe(4);
  });

  it('keeps an error code and details when it translates the message', async () => {
    const issues = [{ path: 'rooms', code: 'OCCUPANCY_INVALID' as const }];
    vi.mocked(holds.createHold).mockRejectedValue(
      new HotelError('OCCUPANCY_INVALID', 'Invalid occupancy', { issues }),
    );
    const response = await api().handle(
      send('POST', '/holds?locale=ko', {
        ratePlanId: RATE_PLAN_ID,
        checkIn: '2028-02-28',
        checkOut: '2028-03-01',
        adults: 2,
      }),
    );
    expect(response.status).toBe(400);
    expect((await json(response)).error).toEqual({
      code: 'OCCUPANCY_INVALID',
      message: errorMessage('OCCUPANCY_INVALID', 'ko'),
      details: { issues },
    });
  });

  it("gives a guest without a locale the request's locale", async () => {
    vi.mocked(place.placeBooking).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    await api().handle(
      send(
        'POST',
        '/bookings',
        { holdId: HOLD_ID, guest: guestBody(), payment: { method: 'card' }, acceptTerms: true },
        { 'accept-language': 'zh-CN' },
      ),
    );
    expect(vi.mocked(place.placeBooking).mock.calls[0]?.[1].guest.locale).toBe('zh-CN');
  });
});

function guestBody(extra: Record<string, unknown> = {}) {
  return {
    givenName: '美玲',
    familyName: '林',
    givenNameLatin: 'Meiling',
    familyNameLatin: 'Lin',
    email: 'lin.meiling@example.com',
    phone: '+886 912 345 678',
    ...extra,
  };
}

describe('request bodies', () => {
  it('answers a POST or PUT without application/json with 415 and never runs the route', async () => {
    const { handle } = api();
    const plain = new Request(`${BASE}/holds`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ ratePlanId: RATE_PLAN_ID }),
    });
    const plainResponse = await handle(plain);
    expect(plainResponse.status).toBe(415);
    expect((await json(plainResponse)).error?.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    const form = new Request(`${BASE}/bookings`, {
      method: 'POST',
      body: new URLSearchParams({ holdId: HOLD_ID }),
    });
    expect((await handle(form)).status).toBe(415);
    const put = new Request(`${BASE}/admin/inventory`, { method: 'PUT', body: '{}' });
    expect((await handle(put)).status).toBe(415);
    expect(holds.createHold).not.toHaveBeenCalled();
    expect(place.placeBooking).not.toHaveBeenCalled();
    expect(admin.setInventory).not.toHaveBeenCalled();
  });

  it('accepts application/json with a charset', async () => {
    vi.mocked(holds.createHold).mockResolvedValue({ id: HOLD_ID } as never);
    const response = await api().handle(
      send(
        'POST',
        '/holds',
        { ratePlanId: RATE_PLAN_ID, checkIn: '2028-02-28', checkOut: '2028-03-01', adults: 2 },
        { 'content-type': 'Application/JSON; charset=utf-8' },
      ),
    );
    expect(response.status).toBe(201);
  });

  it('refuses malformed JSON, a body that is not an object, and fields of the wrong type', async () => {
    const { handle } = api();
    for (const body of ['{"ratePlanId":', '[1,2]', '"text"', 'null']) {
      const response = await handle(send('POST', '/holds', body));
      expect(response.status).toBe(400);
      expect((await json(response)).error?.details).toEqual({
        issues: [{ path: 'body', code: 'VALIDATION_FAILED' }],
      });
    }
    const typed = await handle(
      send('POST', '/holds', {
        ratePlanId: 'abc',
        checkIn: '2028-02-28',
        checkOut: '2028-03-01',
        adults: '2',
      }),
    );
    expect((await json(typed)).error?.details).toEqual({
      issues: [
        { path: 'ratePlanId', code: 'VALIDATION_FAILED' },
        { path: 'adults', code: 'OCCUPANCY_INVALID' },
      ],
    });
    const booking = await handle(
      send('POST', '/bookings', {
        holdId: HOLD_ID,
        guest: guestBody({ email: 7, locale: 7 }),
        payment: { method: 7 },
        acceptTerms: 'yes',
      }),
    );
    expect((await json(booking)).error?.details).toEqual({
      issues: [
        { path: 'guest.locale', code: 'VALIDATION_FAILED' },
        { path: 'guest.email', code: 'VALIDATION_FAILED' },
        { path: 'payment.method', code: 'VALIDATION_FAILED' },
        { path: 'acceptTerms', code: 'VALIDATION_FAILED' },
      ],
    });
    expect(holds.createHold).not.toHaveBeenCalled();
    expect(place.placeBooking).not.toHaveBeenCalled();
  });

  it('refuses a body over 64 KiB, even streamed without a length, and one that is not UTF-8', async () => {
    const { handle } = api();
    const big = await handle(send('POST', '/holds', { pad: 'x'.repeat(70_000) }));
    expect(big.status).toBe(400);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(16 * 1024).fill(32));
      },
    });
    const streamed = await handle(
      new Request(`${BASE}/holds`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: endless,
        duplex: 'half',
      } as RequestInit),
    );
    expect(streamed.status).toBe(400);
    expect(pulled).toBeLessThan(10);
    const latin1 = await handle(
      new Request(`${BASE}/holds`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: new Uint8Array([0x7b, 0x22, 0xe9, 0x22, 0x3a, 0x31, 0x7d]),
      }),
    );
    expect((await json(latin1)).error?.details).toEqual({
      issues: [{ path: 'body', code: 'VALIDATION_FAILED' }],
    });
    const exact = await handle(send('POST', '/holds', `{"pad":"${'x'.repeat(64 * 1024 - 10)}"}`));
    expect((await json(exact)).error?.details).not.toEqual({
      issues: [{ path: 'body', code: 'VALIDATION_FAILED' }],
    });
    expect(holds.createHold).not.toHaveBeenCalled();
  });
});

describe('admin routes', () => {
  const adminGet = (headers: Record<string, string> = {}) => get('/admin/properties', headers);

  const adminRequests = () =>
    createRoutes(deps)
      .filter(isAdminRoute)
      .flatMap((route) =>
        (Object.keys(route.methods) as Method[]).map((method): [Method, string] => [
          method,
          `/${route.segments.map((segment) => (segment === ':id' ? BOOKING_ID : segment)).join('/')}`,
        ]),
      );

  it('guards every route and method under /admin', async () => {
    expect(adminRequests().map(([method, path]) => `${method} ${path}`)).toEqual([
      'GET /admin/properties',
      'GET /admin/bookings',
      `GET /admin/bookings/${BOOKING_ID}`,
      `POST /admin/bookings/${BOOKING_ID}/cancel`,
      `POST /admin/bookings/${BOOKING_ID}/check-in`,
      `POST /admin/bookings/${BOOKING_ID}/check-out`,
      `POST /admin/bookings/${BOOKING_ID}/no-show`,
      'GET /admin/inventory',
      'PUT /admin/inventory',
    ]);
    let asked = 0;
    const counting: AdminGuard = () => {
      asked += 1;
      return { id: 'staff-1', displayName: 'Staff' };
    };
    // No guard, a guard that refuses, and requests from another origin, which it is never asked about.
    const refusals: Array<[Partial<BookingApiOptions>, Record<string, string>]> = [
      [{ adminGuard: undefined }, {}],
      [{ adminGuard: () => null }, {}],
      [{ adminGuard: async () => null }, {}],
      [{ adminGuard: counting }, { 'sec-fetch-site': 'cross-site' }],
      [{ adminGuard: counting }, { 'sec-fetch-site': 'same-site' }],
    ];
    for (const [method, path] of adminRequests()) {
      for (const [options, headers] of refusals) {
        const request =
          method === 'GET' ? get(path, headers) : send(method, path, { reason: 'x' }, headers);
        const response = await api(options).handle(request);
        expect(response.status, `${method} ${path}`).toBe(403);
        expect((await json(response)).error?.code).toBe('ADMIN_ACCESS_DENIED');
      }
    }
    expect(asked).toBe(0);
    for (const service of [
      ...Object.values(admin),
      lifecycle.getBooking,
      lifecycle.cancelBooking,
      lifecycle.checkInBooking,
      lifecycle.checkOutBooking,
      lifecycle.markNoShow,
    ]) {
      expect(service).not.toHaveBeenCalled();
    }
  });

  it('has every admin handler refuse on its own without a verified admin', async () => {
    for (const route of createRoutes(deps).filter(isAdminRoute)) {
      for (const handler of Object.values(route.methods)) {
        const outcome = handler({
          request: get('/admin'),
          query: new URLSearchParams(),
          params: { id: BOOKING_ID },
          locale: 'en',
          body: {},
          paymentDeps: () => ({ ...deps, payments: port }),
          admin: null,
          owned: async () => {
            throw new Error('not a guest route');
          },
        });
        await expect(outcome, route.segments.join('/')).rejects.toMatchObject({
          code: 'ADMIN_ACCESS_DENIED',
        });
      }
    }
    expect(lifecycle.getBooking).not.toHaveBeenCalled();
  });

  it('passes the verified admin to the service', async () => {
    vi.mocked(admin.listPropertiesForAdmin).mockResolvedValue([]);
    const response = await api().handle(adminGet({ 'sec-fetch-site': 'same-origin' }));
    expect(response.status).toBe(200);
    expect(vi.mocked(admin.listPropertiesForAdmin).mock.calls[0]?.[1]).toMatchObject({
      id: 'staff-1',
    });
  });

  it('reads the booking filter from the query', async () => {
    vi.mocked(admin.listBookingsForAdmin).mockResolvedValue({ items: [], nextCursor: null });
    await api().handle(
      get(
        `/admin/bookings?propertyId=${PROPERTY_ID}&status=pending,confirmed&status=cancelled&checkInFrom=2028-02-01&search=ABC&cursor=xyz&limit=10`,
      ),
    );
    expect(vi.mocked(admin.listBookingsForAdmin).mock.calls[0]?.[2]).toEqual({
      propertyId: PROPERTY_ID,
      statuses: ['pending', 'confirmed', 'cancelled'],
      checkInFrom: '2028-02-01',
      checkInTo: undefined,
      search: 'ABC',
      cursor: 'xyz',
      limit: 10,
    });
  });

  it('reads and writes inventory', async () => {
    vi.mocked(admin.getInventoryCalendar).mockResolvedValue([]);
    vi.mocked(admin.setInventory).mockResolvedValue({ createdDays: 1, updatedDays: 2 });
    const { handle } = api();
    const missing = await handle(get('/admin/inventory?from=2028-02-01&to=2028-02-03'));
    expect(missing.status).toBe(400);
    await handle(get(`/admin/inventory?roomTypeId=${RATE_PLAN_ID}&from=2028-02-01&to=2028-02-03`));
    expect(vi.mocked(admin.getInventoryCalendar).mock.calls[0]?.[2]).toEqual({
      roomTypeId: RATE_PLAN_ID,
      from: '2028-02-01',
      to: '2028-02-03',
    });
    const put = await handle(
      send('PUT', '/admin/inventory', {
        roomTypeId: RATE_PLAN_ID,
        from: '2028-02-01',
        to: '2028-02-03',
        total: 4,
      }),
    );
    expect(await json(put)).toEqual({ data: { createdDays: 1, updatedDays: 2 } });
    expect(vi.mocked(admin.setInventory).mock.calls[0]?.[2]).toEqual({
      roomTypeId: RATE_PLAN_ID,
      from: '2028-02-01',
      to: '2028-02-03',
      total: 4,
    });
    const below = new HotelError('INVENTORY_BELOW_ALLOCATED');
    vi.mocked(admin.setInventory).mockRejectedValue(below);
    const refused = await handle(
      send('PUT', '/admin/inventory', {
        roomTypeId: RATE_PLAN_ID,
        from: '2028-02-01',
        to: '2028-02-03',
        total: 0,
      }),
    );
    expect(refused.status).toBe(409);
  });

  it('passes a cancel reason on to cancelBooking, which checks it, and refuses one not a string', async () => {
    vi.mocked(lifecycle.cancelBooking).mockResolvedValue({ booking: bookingView } as never);
    const cancel = (reason: unknown) =>
      api().handle(send('POST', `/admin/bookings/${BOOKING_ID}/cancel`, { reason }));
    for (const reason of ['😀'.repeat(1001), null]) {
      expect((await cancel(reason)).status).toBe(200);
    }
    expect(vi.mocked(lifecycle.cancelBooking).mock.calls.map((call) => call[1].reason)).toEqual([
      '😀'.repeat(1001),
      null,
    ]);
    const response = await cancel(7);
    expect(response.status).toBe(400);
    expect((await json(response)).error?.details).toEqual({
      issues: [{ path: 'reason', code: 'VALIDATION_FAILED' }],
    });
    expect(lifecycle.cancelBooking).toHaveBeenCalledTimes(2);
  });

  it('returns the full booking view to staff', async () => {
    vi.mocked(lifecycle.getBooking).mockResolvedValue(bookingView);
    const response = await api().handle(get(`/admin/bookings/${BOOKING_ID}`));
    expect(JSON.stringify(await json(response))).toContain('lin.meiling@example.com');
  });
});

describe('guestAccess', () => {
  const placeBody = {
    holdId: HOLD_ID.toUpperCase(),
    guest: guestBody(),
    payment: { method: 'card' },
    acceptTerms: true,
  };
  const payment = (body: object) => () =>
    send('POST', `/bookings/${BOOKING_ID.toUpperCase()}/payment`, body);
  const providerReturn = { return_token: 'pg_1' };
  const guarded = (): Array<[string, () => Request, string, string, string]> => [
    ['GET hold', () => get(`/holds/${HOLD_ID}`), 'hold', 'read', 'HOLD_NOT_FOUND'],
    [
      'DELETE hold',
      () => new Request(`${BASE}/holds/${HOLD_ID}`, { method: 'DELETE' }),
      'hold',
      'release',
      'HOLD_NOT_FOUND',
    ],
    ['POST bookings', () => send('POST', '/bookings', placeBody), 'hold', 'book', 'HOLD_NOT_FOUND'],
    ['POST payment check', payment({}), 'booking', 'pay', 'BOOKING_NOT_FOUND'],
    [
      'POST payment',
      payment({ payment: { method: 'card', token: 'tok_2' } }),
      'booking',
      'pay',
      'BOOKING_NOT_FOUND',
    ],
    [
      'POST payment with a return',
      payment({ payment: { method: 'redirect_wallet' }, providerReturn }),
      'booking',
      'pay',
      'BOOKING_NOT_FOUND',
    ],
    [
      'POST payment null return',
      payment({ providerReturn: null }),
      'booking',
      'pay',
      'BOOKING_NOT_FOUND',
    ],
    [
      'POST payment empty return',
      payment({ providerReturn: {} }),
      'booking',
      'pay',
      'BOOKING_NOT_FOUND',
    ],
    ['POST return', payment({ providerReturn }), 'booking', 'return', 'BOOKING_NOT_FOUND'],
  ];

  it('asks for every route that names a hold or booking, and answers 404 when it says no', async () => {
    const asked: unknown[] = [];
    const guestAccess = vi.fn((access: unknown, request: Request) => {
      asked.push([access, request.method]);
      return Promise.resolve(false);
    });
    for (const [name, request, kind, purpose, code] of guarded()) {
      const response = await api({ guestAccess }).handle(request());
      expect([name, response.status, (await json(response)).error?.code]).toEqual([
        name,
        404,
        code,
      ]);
      const id = kind === 'hold' ? HOLD_ID : BOOKING_ID;
      expect([name, asked.pop()]).toEqual([name, [{ kind, id, purpose }, request().method]]);
    }
    expect(holds.getHold).not.toHaveBeenCalled();
    expect(holds.releaseHold).not.toHaveBeenCalled();
    expect(place.placeBooking).not.toHaveBeenCalled();
    expect(place.retryPayment).not.toHaveBeenCalled();
  });

  it('is asked by every public handler whose path has an :id, and by POST /bookings', async () => {
    vi.mocked(list.listProperties).mockResolvedValue({ properties: [], rating: null });
    const refused = new Error('refused');
    const asking: string[] = [];
    for (const route of createRoutes(deps).filter((r) => !isAdminRoute(r))) {
      for (const [method, handler] of Object.entries(route.methods)) {
        const outcome = handler({
          request: get('/'),
          query: new URLSearchParams(),
          params: { id: HOLD_ID, slug: 'stay' },
          locale: 'en',
          body: placeBody,
          paymentDeps: () => ({ ...deps, payments: port }),
          admin: null,
          owned: async () => {
            throw refused;
          },
        });
        const error = await outcome.then(
          () => null,
          (reason: unknown) => reason,
        );
        if (error === refused) asking.push(`${method} /${route.segments.join('/')}`);
      }
    }
    const withId = createRoutes(deps)
      .filter((r) => !isAdminRoute(r) && r.segments.includes(':id'))
      .flatMap((r) => Object.keys(r.methods).map((m) => `${m} /${r.segments.join('/')}`));
    expect(asking.sort()).toEqual([...withId, 'POST /bookings'].sort());
    expect(asking).toHaveLength(4);
  });

  it('runs the route with the id in lower case when it says yes', async () => {
    vi.mocked(place.placeBooking).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    vi.mocked(place.retryPayment).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    const { handle } = api({ guestAccess: async () => true });
    expect((await handle(send('POST', '/bookings', placeBody))).status).toBe(200);
    expect(vi.mocked(place.placeBooking).mock.calls[0]?.[1].holdId).toBe(HOLD_ID);
    const retry = send('POST', `/bookings/${BOOKING_ID.toUpperCase()}/payment`, {});
    expect((await handle(retry)).status).toBe(200);
    expect(vi.mocked(place.retryPayment).mock.calls[0]?.[1].bookingId).toBe(BOOKING_ID);
  });

  it('is not asked for routes that name no hold or booking', async () => {
    vi.mocked(holds.createHold).mockResolvedValue({ id: HOLD_ID } as never);
    vi.mocked(list.listProperties).mockResolvedValue({ properties: [], rating: null });
    vi.mocked(lifecycle.getBooking).mockResolvedValue(bookingView);
    const guestAccess = vi.fn(() => false);
    const { handle } = api({ guestAccess });
    const holdBody = {
      ratePlanId: RATE_PLAN_ID,
      checkIn: '2028-02-28',
      checkOut: '2028-03-01',
      adults: 2,
    };
    expect((await handle(send('POST', '/holds', holdBody))).status).toBe(201);
    expect((await handle(get('/properties'))).status).toBe(200);
    expect((await handle(get(`/admin/bookings/${BOOKING_ID}`))).status).toBe(200);
    expect(guestAccess).not.toHaveBeenCalled();
  });

  it('answers 500 when the hook throws, and refuses a bad id before asking', async () => {
    const guestAccess = vi.fn(() => {
      throw new Error('cookie store down');
    });
    const response = await api({ guestAccess }).handle(get(`/holds/${HOLD_ID}`));
    expect((await json(response)).error?.code).toBe('INTERNAL');
    expect((await json(await api({ guestAccess }).handle(get('/holds/x')))).error?.code).toBe(
      'HOLD_NOT_FOUND',
    );
    expect(guestAccess).toHaveBeenCalledTimes(1);
    expect(holds.getHold).not.toHaveBeenCalled();
  });
});

describe('holds and bookings', () => {
  const holdBody = {
    ratePlanId: RATE_PLAN_ID,
    checkIn: '2028-02-28',
    checkOut: '2028-03-01',
    adults: 2,
    children: 1,
    rooms: 1,
  };

  it('passes the HMAC client key of the configured header to createHold and answers 201', async () => {
    vi.mocked(holds.createHold).mockResolvedValue({ id: HOLD_ID } as never);
    const response = await api().handle(
      send('POST', '/holds', holdBody, { 'x-client-ip': '203.0.113.7' }),
    );
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ data: { id: HOLD_ID } });
    const expected = createHmac('sha256', SECRET)
      .update('thehotel-client:203.0.113.7')
      .digest('hex');
    expect(holds.createHold).toHaveBeenCalledWith(deps, {
      ratePlanId: RATE_PLAN_ID,
      stay: { checkIn: '2028-02-28', checkOut: '2028-03-01' },
      occupancy: { adults: 2, children: 1, rooms: 1 },
      clientKey: expected,
    });
    expect(expected).not.toContain('203.0.113.7');
  });

  it('passes a null client key when the cap is off', async () => {
    vi.mocked(holds.createHold).mockResolvedValue({ id: HOLD_ID } as never);
    const off = createHotelDeps({
      db: fakeDb,
      clock: createTestClock(),
      settings: { paymentMethods: ['card'] },
    });
    await api({ deps: off }).handle(
      send('POST', '/holds', holdBody, { 'x-client-ip': '203.0.113.7' }),
    );
    expect(vi.mocked(holds.createHold).mock.calls[0]?.[1].clientKey).toBeNull();
  });

  it('maps HOLD_LIMIT_REACHED to 429', async () => {
    vi.mocked(holds.createHold).mockRejectedValue(new HotelError('HOLD_LIMIT_REACHED'));
    const response = await api().handle(
      send('POST', '/holds', holdBody, { 'x-client-ip': '203.0.113.7' }),
    );
    expect(response.status).toBe(429);
    expect((await json(response)).error?.code).toBe('HOLD_LIMIT_REACHED');
  });

  it('releases a hold for the guest', async () => {
    vi.mocked(holds.releaseHold).mockResolvedValue();
    const response = await api().handle(
      new Request(`${BASE}/holds/${HOLD_ID}`, { method: 'DELETE' }),
    );
    expect(response.status).toBe(200);
    expect(holds.releaseHold).toHaveBeenCalledWith(deps, HOLD_ID, 'guest_abandoned');
  });

  it('places a booking with the client IP and answers without contact details', async () => {
    vi.mocked(place.placeBooking).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    const response = await api().handle(
      send(
        'POST',
        '/bookings',
        {
          holdId: HOLD_ID,
          guest: guestBody({ locale: 'zh-TW' }),
          payment: { method: 'qr_wallet' },
          acceptTerms: true,
        },
        { 'x-client-ip': '203.0.113.9' },
      ),
    );
    expect(response.status).toBe(200);
    const text = JSON.stringify(await json(response));
    for (const secret of ['lin.meiling@example.com', '+886912345678', 'Late arrival', 'attempts']) {
      expect(text).not.toContain(secret);
    }
    expect(JSON.parse(text).data).toMatchObject({
      outcome: 'confirmed',
      booking: { id: BOOKING_ID, guest: { givenName: '美玲', familyNameLatin: 'Lin' } },
    });
    const [paymentDeps, input] = vi.mocked(place.placeBooking).mock.calls[0] ?? [];
    expect(paymentDeps?.payments).toBe(port);
    expect(input).toEqual({
      holdId: HOLD_ID,
      guest: {
        givenName: '美玲',
        familyName: '林',
        givenNameLatin: 'Meiling',
        familyNameLatin: 'Lin',
        email: 'lin.meiling@example.com',
        phone: '+886 912 345 678',
        phoneCountry: null,
        locale: 'zh-TW',
        marketingEmailConsent: false,
        specialRequests: null,
      },
      payment: { method: 'qr_wallet', token: null },
      acceptTerms: true,
      clientIp: '203.0.113.9',
    });
  });

  it('passes the payment token on to placeBooking, which checks it, and refuses one not a string', async () => {
    vi.mocked(place.placeBooking).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    const book = (token: unknown) =>
      api().handle(
        send('POST', '/bookings', {
          holdId: HOLD_ID,
          guest: guestBody(),
          payment: { method: 'card', token },
          acceptTerms: true,
        }),
      );
    expect((await book('😀'.repeat(2049))).status).toBe(200);
    expect(vi.mocked(place.placeBooking).mock.calls[0]?.[1].payment.token).toBe('😀'.repeat(2049));
    const response = await book(7);
    expect(response.status).toBe(400);
    expect((await json(response)).error?.details).toEqual({
      issues: [{ path: 'payment.token', code: 'VALIDATION_FAILED' }],
    });
    expect(place.placeBooking).toHaveBeenCalledTimes(1);
  });

  it('keeps every outcome field while dropping contact details', async () => {
    const declined: PlaceBookingResult = {
      outcome: 'declined',
      booking: bookingView,
      declineCode: 'card_declined',
      attemptsLeft: 2,
      holdExpiresAt: new Date('2028-02-25T01:15:00.000Z'),
      payBefore: new Date('2028-02-25T01:13:00.000Z'),
    };
    vi.mocked(place.retryPayment).mockResolvedValue(declined);
    const response = await api().handle(send('POST', `/bookings/${BOOKING_ID}/payment`, {}));
    const body = (await json(response)).data as Record<string, unknown>;
    expect(body).toMatchObject({
      outcome: 'declined',
      declineCode: 'card_declined',
      attemptsLeft: 2,
      holdExpiresAt: '2028-02-25T01:15:00.000Z',
      payBefore: '2028-02-25T01:13:00.000Z',
    });
    expect(JSON.stringify(body)).not.toContain('example.com');
    expect(JSON.stringify(body)).not.toContain('+886');
  });

  describe('POST /bookings/:id/payment', () => {
    const retry = (body: unknown) =>
      api().handle(send('POST', `/bookings/${BOOKING_ID}/payment`, body));

    it('passes a valid providerReturn and the payment on to retryPayment', async () => {
      vi.mocked(place.retryPayment).mockResolvedValue({
        outcome: 'confirmed',
        booking: bookingView,
      });
      const providerReturn = Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [
          `${'n'.repeat(63)}${i % 10}${i >= 10 ? 'x' : ''}`.slice(-64),
          'v'.repeat(2048),
        ]),
      );
      const response = await retry({
        payment: { method: 'redirect_wallet', token: 't' },
        providerReturn,
      });
      expect(response.status).toBe(200);
      const input = vi.mocked(place.retryPayment).mock.calls[0]?.[1];
      expect(input).toEqual({
        bookingId: BOOKING_ID,
        payment: { method: 'redirect_wallet', token: 't' },
        providerReturn,
        clientIp: null,
      });
      expect(Object.keys(input?.providerReturn ?? {})).toHaveLength(20);
      const text = JSON.stringify(await json(response));
      expect(text).not.toContain('lin.meiling@example.com');
      expect(text).not.toContain('+886912345678');
    });

    it('passes return_token style returns and nothing when the body is empty', async () => {
      vi.mocked(place.retryPayment).mockResolvedValue({
        outcome: 'confirmed',
        booking: bookingView,
      });
      await retry({ providerReturn: { return_token: 'abc123' } });
      expect(vi.mocked(place.retryPayment).mock.calls[0]?.[1]).toEqual({
        bookingId: BOOKING_ID,
        providerReturn: { return_token: 'abc123' },
        clientIp: null,
      });
      await retry({});
      expect(vi.mocked(place.retryPayment).mock.calls[1]?.[1]).toEqual({
        bookingId: BOOKING_ID,
        clientIp: null,
      });
    });

    it('passes any string pairs on to retryPayment, which checks them, and a null providerReturn', async () => {
      vi.mocked(place.retryPayment).mockResolvedValue({
        outcome: 'confirmed',
        booking: bookingView,
      });
      const providerReturn = { return_token: 'a\u0000b', ['n'.repeat(65)]: 'v' };
      expect((await retry({ providerReturn })).status).toBe(200);
      expect(vi.mocked(place.retryPayment).mock.calls[0]?.[1].providerReturn).toEqual(
        providerReturn,
      );
      expect((await retry({ providerReturn: null })).status).toBe(200);
      expect(vi.mocked(place.retryPayment).mock.calls[1]?.[1].providerReturn).toBeNull();
    });

    it('refuses a providerReturn that is not string pairs', async () => {
      for (const providerReturn of [
        { return_token: 123 },
        { return_token: null },
        { nested: { a: 'b' } },
        ['return_token', 'abc'],
        'return_token=abc',
      ]) {
        const response = await retry({ providerReturn });
        expect(response.status).toBe(400);
        expect((await json(response)).error?.details).toEqual({
          issues: [{ path: 'providerReturn', code: 'VALIDATION_FAILED' }],
        });
      }
      expect(place.retryPayment).not.toHaveBeenCalled();
    });
  });
});

describe('onChange', () => {
  function recording(behaviour: 'ok' | 'throw' | 'reject' = 'ok') {
    const events: Array<{ event: BookingApiEvent; request: Request }> = [];
    const onChange = (event: BookingApiEvent, request: Request) => {
      events.push({ event, request });
      if (behaviour === 'throw') throw new Error('hook failed');
      if (behaviour === 'reject') return Promise.reject(new Error('hook failed'));
      return undefined;
    };
    return { events, onChange };
  }

  const otherBooking = {
    ...bookingView,
    id: '00000000-0000-4000-800c-000000000002',
    holdId: '00000000-0000-4000-800b-000000000002',
  };

  function mockWrites() {
    vi.mocked(holds.createHold).mockResolvedValue({ id: HOLD_ID } as never);
    vi.mocked(holds.releaseHold).mockResolvedValue();
    vi.mocked(place.placeBooking).mockResolvedValue({ outcome: 'confirmed', booking: bookingView });
    vi.mocked(place.retryPayment).mockResolvedValue({
      outcome: 'confirmed',
      booking: otherBooking,
    });
    vi.mocked(lifecycle.cancelBooking).mockResolvedValue({
      booking: bookingView,
      evaluation: {} as never,
      refund: null,
    });
    for (const action of [
      lifecycle.checkInBooking,
      lifecycle.checkOutBooking,
      lifecycle.markNoShow,
    ]) {
      vi.mocked(action).mockResolvedValue(bookingView);
    }
  }

  const writes = (): Array<[Request, BookingApiEvent]> => [
    [
      send('POST', '/holds', {
        ratePlanId: RATE_PLAN_ID,
        checkIn: '2028-02-28',
        checkOut: '2028-03-01',
        adults: 2,
      }),
      { type: 'hold_created', holdId: HOLD_ID },
    ],
    [
      new Request(`${BASE}/holds/${HOLD_ID}`, { method: 'DELETE' }),
      { type: 'hold_released', holdId: HOLD_ID },
    ],
    [
      send('POST', '/bookings', {
        holdId: HOLD_ID,
        guest: guestBody(),
        payment: { method: 'card' },
        acceptTerms: true,
      }),
      { type: 'booking_changed', bookingId: BOOKING_ID, holdId: HOLD_ID },
    ],
    [
      send('POST', `/bookings/${otherBooking.id}/payment`, {}),
      { type: 'booking_changed', bookingId: otherBooking.id, holdId: otherBooking.holdId },
    ],
    ...['cancel', 'check-in', 'check-out', 'no-show'].map((action): [Request, BookingApiEvent] => [
      send(
        'POST',
        `/admin/bookings/${BOOKING_ID}/${action}`,
        action === 'cancel' ? { reason: 'Guest called' } : {},
      ),
      { type: 'booking_changed', bookingId: BOOKING_ID, holdId: HOLD_ID },
    ]),
  ];

  it('is awaited after each successful write with the ids and the request, before the response', async () => {
    mockWrites();
    let settled = false;
    const seen: BookingApiEvent[] = [];
    const handle = api({
      onChange: async (event) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        seen.push(event);
        settled = true;
      },
    }).handle;
    for (const [request, event] of writes()) {
      settled = false;
      const response = await handle(request);
      expect(response.status).toBeLessThan(300);
      expect(settled).toBe(true);
      expect(seen.at(-1)).toEqual(event);
    }
    expect(seen).toHaveLength(8);
    expect(vi.mocked(lifecycle.cancelBooking).mock.calls[0]?.[1]).toMatchObject({
      bookingId: BOOKING_ID,
      reason: 'Guest called',
      admin: { id: 'staff-1' },
    });
  });

  it('passes the request it answers', async () => {
    mockWrites();
    const { events, onChange } = recording();
    const request = send('POST', '/holds', {
      ratePlanId: RATE_PLAN_ID,
      checkIn: '2028-02-28',
      checkOut: '2028-03-01',
      adults: 2,
    });
    await api({ onChange }).handle(request);
    expect(events[0]?.request).toBe(request);
  });

  it('is not called for reads or refused requests', async () => {
    mockWrites();
    vi.mocked(holds.getHold).mockResolvedValue({ id: HOLD_ID } as never);
    vi.mocked(lifecycle.getBooking).mockResolvedValue(bookingView);
    vi.mocked(admin.setInventory).mockResolvedValue({ createdDays: 0, updatedDays: 1 });
    const { events, onChange } = recording();
    const { handle } = api({ onChange });
    await handle(get(`/holds/${HOLD_ID}`));
    await handle(get(`/admin/bookings/${BOOKING_ID}`));
    await handle(
      send('PUT', '/admin/inventory', {
        roomTypeId: RATE_PLAN_ID,
        from: '2028-02-01',
        to: '2028-02-02',
        total: 1,
      }),
    );
    vi.mocked(holds.createHold).mockRejectedValue(new HotelError('INVENTORY_UNAVAILABLE'));
    vi.mocked(place.placeBooking).mockRejectedValue(new HotelError('PRICE_CHANGED'));
    vi.mocked(place.retryPayment).mockRejectedValue(new HotelError('PAYMENT_IN_PROGRESS'));
    vi.mocked(lifecycle.checkInBooking).mockRejectedValue(new HotelError('BOOKING_STATE_INVALID'));
    for (const [request] of writes().filter((_, index) => [0, 2, 3, 5].includes(index))) {
      expect((await handle(request)).status).toBe(409);
    }
    expect(
      (
        await api({ onChange, adminGuard: undefined }).handle(
          send('POST', `/admin/bookings/${BOOKING_ID}/no-show`, {}),
        )
      ).status,
    ).toBe(403);
    expect((await handle(send('POST', '/holds', '{'))).status).toBe(400);
    expect(events).toEqual([]);
  });

  it('ignores a hook that throws or rejects and leaves the response unchanged', async () => {
    mockWrites();
    for (const behaviour of ['throw', 'reject'] as const) {
      const quiet = await api().handle(writes()[2]?.[0] as Request);
      const { events, onChange } = recording(behaviour);
      const loud = await api({ onChange }).handle(writes()[2]?.[0] as Request);
      expect(events).toHaveLength(1);
      expect(loud.status).toBe(quiet.status);
      expect(await loud.json()).toEqual(await quiet.json());
      const created = await api({ onChange }).handle(writes()[0]?.[0] as Request);
      expect(created.status).toBe(201);
      expect(await json(created)).toEqual({ data: { id: HOLD_ID } });
    }
  });
});
