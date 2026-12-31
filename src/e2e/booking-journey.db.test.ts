// One guest journey through the public entry points against Postgres: search, availability, quote,
// hold, payment (success, decline, timeout then retry, action required), confirmation, the outbox,
// cancellation by the stored policy in the property's zone, and erasure.
import pg from 'pg';
import { beforeAll, expect, it } from 'vitest';
import { listBookingsForAdmin } from '../admin/index.ts';
import {
  type BookingView,
  cancelBooking,
  findBookingByReference,
  getBooking,
  type PaymentDeps,
  type PlaceBookingResult,
  placeBooking,
  previewCancellation,
  retryPayment,
} from '../booking/index.ts';
import { freeCancellationDeadline } from '../cancellation/index.ts';
import { i18nFor, renderPolicyText } from '../i18n/index.ts';
import {
  clientKeyFor,
  createHotelDeps,
  type HotelDb,
  type HotelDeps,
  HotelError,
  type IsoDate,
  type LocalizedText,
  type Stay,
} from '../index.ts';
import { createHold, getAvailability, getHold } from '../inventory/index.ts';
import { type DeliveryDeps, deliverPendingMessages, type OutgoingEmail } from '../outbox/index.ts';
import { paymentIdempotencyKey } from '../payments/index.ts';
import { quoteRatePlan } from '../pricing/index.ts';
import {
  eraseProfile,
  findProfileByEmail,
  type GuestInput,
  getProfile,
  getStayHistory,
} from '../profiles/index.ts';
import { searchProperties } from '../search/index.ts';
import {
  buildPropertyFixture,
  createFakePaymentPort,
  createTestAdmin,
  createTestClock,
  type FakePaymentPort,
  findInventoryDrift,
  insertInventory,
  insertPropertyFixture,
  TEST_SETTINGS,
  type TestClock,
} from '../testing/index.ts';
import { describeDb } from '../testing/vitest.ts';

const d = (value: string) => value as IsoDate;
/** Across 29 February 2028; check-in 2028-02-28 15:00 at the property (UTC+12). */
const stay: Stay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') };
const occupancy = { adults: 2, children: 0, rooms: 1 };
/** Top tier, flexible: 2 nights x 30,000 + cleaning 3,000, plus 10% tax, in cents. */
const TOTAL = 69_300;
const SECRET = 'journey-client-key-secret-0123456789';

const CLEANING: LocalizedText = {
  en: 'Cleaning fee',
  ja: '清掃料',
  'zh-CN': '清洁费',
  'zh-TW': '清潔費',
  ko: '청소비',
};

const wang: GuestInput = {
  givenName: '小明',
  familyName: '王',
  givenNameLatin: 'Xiaoming',
  familyNameLatin: 'Wang',
  email: 'Wang.Xiaoming@Example.com',
  phone: '+86 138 0013 8000',
  locale: 'zh-CN',
  marketingEmailConsent: true,
  specialRequests: '王小明 arrives late',
};
const kim: GuestInput = {
  givenName: '민준',
  familyName: '김',
  givenNameLatin: 'Minjun',
  familyNameLatin: 'Kim',
  email: 'minjun.kim@example.com',
  phone: '010-1234-5678',
  phoneCountry: 'KR',
  locale: 'ko',
};
const yamada: GuestInput = {
  givenName: '太郎',
  familyName: '山田',
  givenNameLatin: 'Taro',
  familyNameLatin: 'Yamada',
  email: 'taro.yamada@example.com',
  phone: '090-1234-5678',
  phoneCountry: 'JP',
  locale: 'ja',
};

function codeOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof HotelError ? error.code : String(error)),
  );
}

function confirmed(result: PlaceBookingResult): BookingView {
  if (result.outcome !== 'confirmed') throw new Error(`expected confirmed, got ${result.outcome}`);
  return result.booking;
}

describeDb('booking journey through the public entry points', (database) => {
  let db: HotelDb;
  let clock: TestClock;
  let deps: HotelDeps;
  let port: FakePaymentPort;
  let paying: PaymentDeps;
  let mail: DeliveryDeps;
  const sent: OutgoingEmail[] = [];
  const fixture = buildPropertyFixture({ n: 901, slug: 'journey-stay' });
  const top = fixture.roomTypes[0];
  const flex = fixture.ratePlans[0];
  const headers = new Headers({ 'x-client-ip': '203.0.113.7' });
  const bookings: Record<'wang' | 'kim' | 'yamada', BookingView | null> = {
    wang: null,
    kim: null,
    yamada: null,
  };
  const booked = (who: keyof typeof bookings) => {
    const booking = bookings[who];
    if (!booking) throw new Error(`no booking for ${who} yet`);
    return booking;
  };

  beforeAll(async () => {
    db = database().db;
    if (!top || !flex) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await db.orm.public.PropertyFee.where({ propertyId: fixture.property.id }).updateAndCount({
      name: CLEANING,
    });
    await insertInventory(db, {
      roomTypeId: top.id,
      from: d('2028-02-26'),
      to: d('2028-03-03'),
      total: 3,
    });
    clock = createTestClock();
    deps = createHotelDeps({
      db,
      clock,
      settings: { ...TEST_SETTINGS, clientIpHeader: 'x-client-ip', clientKeySecret: SECRET },
    });
    port = createFakePaymentPort({ clock, timeoutsApplied: true });
    paying = { ...deps, payments: port };
    mail = {
      ...deps,
      transport: {
        async send(email) {
          sent.push(email);
        },
      },
      render: (message) => ({
        to: message.toEmail,
        subject: `${message.kind} ${message.payload.reference}`,
        text: `${message.payload.guestName}\n${message.payload.policyText}`,
      }),
    };
  });

  const free = async () => {
    const [room] = await getAvailability(deps, { roomTypeIds: [top?.id ?? ''], stay });
    return room?.availableRooms;
  };
  const hold = () =>
    createHold(deps, {
      ratePlanId: flex?.id ?? '',
      stay,
      occupancy,
      clientKey: clientKeyFor(headers, deps.settings),
    });
  const place = (holdId: string, guest: GuestInput, method: 'card' | 'redirect_wallet' = 'card') =>
    placeBooking(paying, {
      holdId,
      guest,
      payment: { method, token: 'tok_journey' },
      acceptTerms: true,
      clientIp: '203.0.113.7',
    });

  it("finds the property, its live availability and the price with tax in the property's currency", async () => {
    const result = await searchProperties(deps, { region: fixture.region.code, stay, occupancy });
    const hit = result.hits.find((entry) => entry.slug === 'journey-stay');
    const offer = hit?.offers[0];
    expect(offer).toMatchObject({
      roomTypeId: top?.id,
      tier: { kind: 'suite', rank: 0, code: 'suite', name: fixture.tiers[0]?.name },
      availableRooms: 3,
      scarce: false,
    });
    const plan = offer?.ratePlans.find((entry) => entry.ratePlanId === flex?.id);
    expect(plan?.quote).toMatchObject({
      currency: 'USD',
      nights: 2,
      roomSubtotal: 60_000,
      feeTotal: 3_000,
      taxAmount: 6_300,
      total: TOTAL,
    });
    expect(plan?.quote.lines.map((line) => [line.kind, line.date, line.amount])).toEqual([
      ['room_night', '2028-02-28', 30_000],
      ['room_night', '2028-02-29', 30_000],
      ['fee', null, 3_000],
      ['tax', null, 6_300],
    ]);
    expect(hit?.fromTotal).toBe(Math.min(...(offer?.ratePlans ?? []).map((p) => p.quote.total)));
    expect(await free()).toBe(3);
    expect(await quoteRatePlan(db, { ratePlanId: flex?.id ?? '', stay, occupancy })).toEqual(
      plan?.quote,
    );
  });

  it('holds a room, which leaves the rest scarce, and keeps the quote the guest reviews', async () => {
    const view = await hold();
    expect(view).toMatchObject({
      status: 'active',
      stay,
      quote: { total: TOTAL },
      roomType: { tier: { rank: 0, code: 'suite' } },
      ratePlan: { code: 'flex', refundable: true },
    });
    expect(await getHold(deps, view.id)).toMatchObject({ id: view.id, status: 'active' });
    expect(await free()).toBe(2);
    const again = await searchProperties(deps, { stay, occupancy });
    expect(again.hits[0]?.offers[0]).toMatchObject({ availableRooms: 2, scarce: true });

    // A decline keeps the booking pending and the hold kept; the timeout's retry asks the provider
    // first, so the payment that went through is not charged twice.
    port.queue('authorize', 'declined', 'timeout');
    const declined = await place(view.id, wang);
    expect(declined).toMatchObject({ outcome: 'declined', attemptsLeft: 2 });
    const bookingId = declined.booking.id;
    const timedOut = await retryPayment(paying, {
      bookingId,
      payment: { method: 'card', token: 'tok_journey_2' },
    });
    expect(timedOut).toMatchObject({ outcome: 'pending', reason: 'timeout' });
    expect(await free()).toBe(2);
    const booking = confirmed(await retryPayment(paying, { bookingId }));
    expect(booking).toMatchObject({
      status: 'confirmed',
      guest: { email: 'wang.xiaoming@example.com', phoneE164: '+8613800138000' },
      payment: { paidAmount: TOTAL, refundedAmount: 0, declines: 1 },
      policy: { locale: 'zh-CN' },
    });
    expect(port.applied('authorize')).toEqual([paymentIdempotencyKey(bookingId, 'authorize', 2)]);
    expect(port.applied('capture')).toHaveLength(1);
    expect(booking.policy.text).toBe(
      renderPolicyText(booking.policy.snapshot, 'zh-CN', i18nFor(deps.settings)),
    );
    expect(booking.policy.text).toContain('免费取消');
    bookings.wang = booking;
  });

  it('confirms a wallet payment that needs the guest at the provider', async () => {
    port.queue('authorize', 'action_required');
    const view = await hold();
    const waiting = await place(view.id, kim, 'redirect_wallet');
    if (waiting.outcome !== 'action_required') throw new Error(waiting.outcome);
    expect(waiting.action).toMatchObject({ type: 'redirect' });
    expect(waiting.booking.status).toBe('pending');
    const key = paymentIdempotencyKey(waiting.booking.id, 'authorize', 1);
    port.completeAction(key, 'success');
    const booking = confirmed(
      await retryPayment(paying, {
        bookingId: waiting.booking.id,
        providerReturn: { return_token: 'pg_journey' },
      }),
    );
    expect(booking.payment).toMatchObject({ method: 'redirect_wallet', paidAmount: TOTAL });
    const retrieve = port.calls.find(
      (call) => call.operation === 'retrieve' && call.idempotencyKey === key,
    );
    expect(retrieve && 'request' in retrieve ? retrieve.request : null).toMatchObject({
      providerReturn: { return_token: 'pg_journey' },
      method: 'redirect_wallet',
      amount: TOTAL,
    });
    bookings.kim = booking;
  });

  it('sells the last room once, then the stay is sold out', async () => {
    bookings.yamada = confirmed(await place((await hold()).id, yamada));
    expect(await free()).toBe(0);
    expect(await codeOf(hold())).toBe('INVENTORY_UNAVAILABLE');
    expect((await searchProperties(deps, { stay, occupancy })).hits).toEqual([]);
    const admin = await createTestAdmin();
    const page = await listBookingsForAdmin(deps, admin, { propertyId: fixture.property.id });
    expect(page.items.map((row) => row.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect((await findBookingByReference(deps, booked('wang').reference))?.id).toBe(
      booked('wang').id,
    );
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('delivers one confirmation per booking, in the guest language', async () => {
    expect(await deliverPendingMessages(mail)).toEqual({ sent: 3, retried: 0, failed: 0 });
    expect(sent.map((email) => email.to).sort()).toEqual([
      'minjun.kim@example.com',
      'taro.yamada@example.com',
      'wang.xiaoming@example.com',
    ]);
    const toWang = sent.find((email) => email.to === 'wang.xiaoming@example.com');
    expect(toWang?.subject).toBe(`booking_confirmation ${booked('wang').reference}`);
    expect(toWang?.text).toContain(booked('wang').policy.text);
    const toYamada = sent.find((email) => email.to === 'taro.yamada@example.com');
    expect(toYamada?.text).toContain('無料でキャンセル');
    expect(await deliverPendingMessages(mail)).toEqual({ sent: 0, retried: 0, failed: 0 });
  });

  it("cancels by the stored policy in the property's zone and refunds what the window allows", async () => {
    const admin = await createTestAdmin();
    // 48 hours before 2028-02-28 15:00 at UTC+12, written as a guest in UTC-8 would see it: free.
    expect(freeCancellationDeadline(booked('wang').policy.snapshot)).toEqual(
      new Date('2028-02-26T15:00:00+12:00'),
    );
    clock.set('2028-02-25T19:00:00-08:00');
    expect(await previewCancellation(deps, booked('wang').id)).toMatchObject({
      hoursBeforeCheckIn: 48,
      fee: 0,
      refund: TOTAL,
    });
    const first = await cancelBooking(paying, { bookingId: booked('wang').id, admin });
    expect(first.evaluation).toMatchObject({ fee: 0, refund: TOTAL, freeCancellation: true });
    expect(first.refund).toMatchObject({ outcome: 'success', status: 'refunded' });
    expect(first.booking).toMatchObject({
      status: 'cancelled',
      payment: { refundedAmount: TOTAL },
      cancellation: { by: 'admin', code: 'staff_cancelled', fee: 0 },
    });

    // One minute past the free window: 50%, rounded down.
    clock.set('2028-02-26T15:01:00+12:00');
    const second = await cancelBooking(paying, { bookingId: booked('kim').id, admin });
    expect(second.evaluation).toMatchObject({ chargeBasisPoints: 5_000, fee: 34_650 });
    expect(second.booking.payment).toMatchObject({ paidAmount: TOTAL, refundedAmount: 34_650 });

    // Inside the last 24 hours: nothing is owed back, so no refund call.
    clock.set('2028-02-27T15:00:01+12:00');
    const third = await cancelBooking(paying, { bookingId: booked('yamada').id, admin });
    expect(third.evaluation).toMatchObject({ chargeBasisPoints: 10_000, refund: 0 });
    expect(third.refund).toBeNull();
    expect(third.booking.payment.refundedAmount).toBe(0);

    expect(port.applied('refund')).toHaveLength(2);
    expect(await free()).toBe(3);
    expect(await findInventoryDrift(db)).toEqual([]);
    expect(await deliverPendingMessages(mail)).toEqual({ sent: 3, retried: 0, failed: 0 });
    expect(sent.filter((email) => email.subject.startsWith('booking_cancellation'))).toHaveLength(
      3,
    );
  });

  it('erases a guest profile and leaves no trace of the guest in their rows', async () => {
    const profile = await findProfileByEmail(deps, 'WANG.XIAOMING@example.com');
    expect(profile).toMatchObject({
      id: booked('wang').guestProfileId,
      givenName: '小明',
      nameScript: 'Hani',
      phoneE164: '+8613800138000',
      preferredLocale: 'zh-CN',
      marketingEmailConsent: true,
    });
    const profileId = booked('wang').guestProfileId;
    expect(await eraseProfile(deps, profileId)).toBe('anonymized');
    expect(await findProfileByEmail(deps, 'wang.xiaoming@example.com')).toBeNull();
    expect(await getProfile(deps, profileId)).toMatchObject({
      email: null,
      givenName: null,
      marketingEmailConsent: false,
    });
    expect((await getBooking(deps, booked('wang').id)).guest).toEqual({
      givenName: null,
      familyName: null,
      givenNameLatin: null,
      familyNameLatin: null,
      email: null,
      phoneE164: null,
    });
    expect((await getStayHistory(deps, profileId)).map((entry) => entry.bookingId)).toEqual([
      booked('wang').id,
    ]);
    const client = new pg.Client({ connectionString: database().url });
    await client.connect();
    try {
      const { rows } = await client.query<{ row: string }>(
        `SELECT row_to_json(p)::text AS row FROM "GuestProfile" p WHERE p.id = $1
         UNION ALL SELECT row_to_json(b)::text FROM "Booking" b WHERE b."guestProfileId" = $1
         UNION ALL SELECT row_to_json(m)::text FROM "OutboundMessage" m
           JOIN "Booking" b ON b.id = m."bookingId" WHERE b."guestProfileId" = $1
         UNION ALL SELECT row_to_json(a)::text FROM "PaymentAttempt" a
           JOIN "Booking" b ON b.id = a."bookingId" WHERE b."guestProfileId" = $1`,
        [profileId],
      );
      expect(rows.length).toBeGreaterThan(4);
      for (const needle of ['wang.xiaoming', '小明', 'Xiaoming', '8613800138000', '王']) {
        expect(rows.filter(({ row }) => row.includes(needle))).toEqual([]);
      }
    } finally {
      await client.end();
    }
    expect(await findProfileByEmail(deps, 'minjun.kim@example.com')).not.toBeNull();
  });
});
