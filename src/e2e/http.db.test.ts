// The HTTP handlers with every real service behind them, over the demo seed, against Postgres.
import { beforeAll, expect, it } from 'vitest';
import type { BookingApi, BookingApiEvent } from '../http/index.ts';
import { createBookingApi, createHealthHandler } from '../http/index.ts';
import { errorMessage } from '../i18n/index.ts';
import { createHotelDeps, type HotelDeps } from '../index.ts';
import {
  createFakePaymentPort,
  createTestClock,
  type DemoSeed,
  type FakePaymentPort,
  findInventoryDrift,
  seedDemoData,
} from '../testing/index.ts';
import { describeDb } from '../testing/vitest.ts';

const BASE = 'http://127.0.0.1/api/hotel';
const SECRET = 'http-e2e-client-key-secret-0123456789';

describeDb('HTTP handlers over the demo seed', (database) => {
  let deps: HotelDeps;
  let port: FakePaymentPort;
  let api: BookingApi;
  let seed: DemoSeed;
  const events: BookingApiEvent[] = [];

  beforeAll(async () => {
    const { db } = database();
    const clock = createTestClock();
    seed = await seedDemoData(db, { clock });
    deps = createHotelDeps({
      db,
      clock,
      settings: { clientIpHeader: 'x-client-ip', clientKeySecret: SECRET },
    });
    port = createFakePaymentPort({ clock });
    api = createBookingApi({
      deps,
      payments: () => port,
      adminGuard: () => ({ id: 'staff-1', displayName: 'Front desk' }),
      basePath: '/api/hotel',
      onChange: (event) => {
        events.push(event);
      },
    });
  });

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await api.handle(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          'x-client-ip': '198.51.100.20',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) };
  };
  const admin = { 'sec-fetch-site': 'same-origin' };

  it('answers health from the database, directly and through the API', async () => {
    const direct = await createHealthHandler(deps)(new Request(`${BASE}/health`));
    expect(await direct.json()).toMatchObject({
      data: { ok: true, properties: seed.properties.length },
    });
    expect((await call('GET', '/health')).json).toMatchObject({ data: { ok: true } });
  });

  it('books the leap-year stay through the routes a site calls, then staff cancel it', async () => {
    const stay = seed.leapStay;
    if (!stay) throw new Error('the demo seed has no leap stay at the fixed clock');
    const list = await call('GET', '/properties?locale=ja');
    expect(list.status).toBe(200);
    expect(list.json.data.properties).toHaveLength(seed.properties.length);
    expect(list.json.data.rating).toMatchObject({ includesSamples: true });

    const query = `checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&adults=2&children=0&rooms=1`;
    const search = await call('GET', `/search?${query}`);
    expect(search.status).toBe(200);
    const hit = search.json.data.hits[0];
    const offer = hit.offers[0];
    expect(offer.tier).toMatchObject({ kind: 'double_king', rank: 0 });
    const plan = offer.ratePlans[0];

    const detail = await call('GET', `/properties/${hit.slug}?${query}`);
    expect(detail.json.data).toMatchObject({ slug: hit.slug });
    expect(detail.json.data.nearby.length).toBeGreaterThan(0);
    const calendar = await call(
      'GET',
      `/properties/${hit.slug}/calendar?from=${stay.checkIn}&to=${stay.checkOut}&adults=2`,
    );
    expect(calendar.json.data.map((night: { date: string }) => night.date)).toContain('2028-02-29');

    const hold = await call('POST', '/holds', {
      ratePlanId: plan.ratePlanId,
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      adults: 2,
      children: 0,
      rooms: 1,
    });
    expect(hold.status).toBe(201);
    expect(hold.json.data.quote.totalYen).toBe(plan.quote.totalYen);
    expect((await call('GET', `/holds/${hold.json.data.id}`)).json.data.status).toBe('active');

    const body = {
      holdId: hold.json.data.id,
      guest: {
        givenName: '美玲',
        familyName: '陳',
        givenNameLatin: 'Meiling',
        familyNameLatin: 'Chen',
        email: 'meiling.chen@example.com',
        phone: '0912-345-678',
        phoneCountry: 'TW',
        locale: 'zh-TW',
      },
      payment: { method: 'card', token: 'tok_http' },
      acceptTerms: true,
    };
    const placed = await call('POST', '/bookings', body);
    expect(placed.status).toBe(200);
    expect(placed.json.data).toMatchObject({
      outcome: 'confirmed',
      booking: { status: 'confirmed', locale: 'zh-TW', guest: { familyName: '陳' } },
    });
    expect(placed.text).not.toContain('meiling.chen@example.com');
    expect(placed.text).not.toContain('886912345678');
    const bookingId = placed.json.data.booking.id;

    const again = await call('POST', '/bookings', body);
    expect(again.json.data).toMatchObject({ outcome: 'confirmed', booking: { id: bookingId } });
    const retry = await call('POST', `/bookings/${bookingId}/payment`, {});
    expect(retry.json.data.outcome).toBe('confirmed');
    expect(port.calls.filter((c) => c.operation === 'authorize')).toHaveLength(1);

    const staffView = await call('GET', `/admin/bookings/${bookingId}`, undefined, admin);
    expect(staffView.json.data.guest).toMatchObject({
      email: 'meiling.chen@example.com',
      phoneE164: '+886912345678',
    });
    expect((await call('GET', `/admin/bookings/${bookingId}`)).status).toBe(200);
    expect(
      (
        await call('GET', `/admin/bookings/${bookingId}`, undefined, {
          'sec-fetch-site': 'cross-site',
        })
      ).status,
    ).toBe(403);
    const cancelled = await call(
      'POST',
      `/admin/bookings/${bookingId}/cancel`,
      { reason: 'Guest phoned' },
      admin,
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.data.booking).toMatchObject({
      status: 'cancelled',
      cancellation: { code: 'staff_cancelled', reason: 'Guest phoned' },
    });
    expect(events.map((event) => event.type)).toEqual([
      'hold_created',
      'booking_changed',
      'booking_changed',
      'booking_changed',
      'booking_changed',
    ]);
    expect(await findInventoryDrift(deps.db)).toEqual([]);
  });

  it('releases a hold, manages inventory, and refuses bad requests in the guest language', async () => {
    const stay = seed.leapStay;
    if (!stay) throw new Error('no leap stay');
    const search = await call(
      'GET',
      `/search?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&adults=1&children=0&rooms=1`,
    );
    const plan = search.json.data.hits[0].offers[0].ratePlans[0];
    const hold = await call('POST', '/holds', {
      ratePlanId: plan.ratePlanId,
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      adults: 1,
      children: 0,
      rooms: 1,
    });
    const released = await call('DELETE', `/holds/${hold.json.data.id}`);
    expect(released.json.data).toEqual({ holdId: hold.json.data.id, status: 'released' });

    const roomTypeId = search.json.data.hits[0].offers[0].roomTypeId;
    const inventory = await call(
      'PUT',
      '/admin/inventory',
      { roomTypeId, from: stay.checkIn, to: stay.checkOut, stopSell: true },
      admin,
    );
    expect(inventory.status).toBe(200);
    const calendar = await call(
      'GET',
      `/admin/inventory?roomTypeId=${roomTypeId}&from=${stay.checkIn}&to=${stay.checkOut}`,
      undefined,
      admin,
    );
    expect(calendar.json.data.every((day: { stopSell: boolean }) => day.stopSell)).toBe(true);

    const leapless = await call(
      'GET',
      '/search?checkIn=2027-02-29&checkOut=2027-03-01&adults=2&locale=ja',
    );
    expect(leapless.status).toBe(400);
    expect(leapless.json.error).toMatchObject({
      code: 'DATE_INVALID',
      message: errorMessage('DATE_INVALID', 'ja'),
    });
    const backwards = await call(
      'GET',
      '/search?checkIn=2028-03-02&checkOut=2028-03-01&adults=2',
      undefined,
      { 'accept-language': 'ko-KR,ko;q=0.9' },
    );
    expect(backwards.json.error).toMatchObject({
      code: 'STAY_CHECKOUT_NOT_AFTER_CHECKIN',
      message: errorMessage('STAY_CHECKOUT_NOT_AFTER_CHECKIN', 'ko'),
    });
    const plain = await api.handle(
      new Request(`${BASE}/holds`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      }),
    );
    expect(plain.status).toBe(415);
    expect((await call('GET', '/nowhere')).status).toBe(404);
  });
});
