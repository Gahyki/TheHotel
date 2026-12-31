// The library's core guarantees, one named test each, through the public entry points against
// Postgres. Section tests cover the same rules in more depth.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  cancelBooking,
  getBooking,
  type PaymentDeps,
  type PlaceBookingResult,
  placeBooking,
  retryPayment,
} from '../booking/index.ts';
import { freeCancellationDeadline } from '../cancellation/index.ts';
import { eachNight, isLeapYear, parseIsoDate } from '../dates/index.ts';
import { formatDateTime, i18nFor, renderPolicyText } from '../i18n/index.ts';
import {
  createHotelDeps,
  type HotelDb,
  HotelError,
  type IsoDate,
  type Locale,
  type Stay,
} from '../index.ts';
import { createHold, getAvailability, getHold, sweepExpiredHolds } from '../inventory/index.ts';
import { paymentIdempotencyKey } from '../payments/index.ts';
import { quoteRatePlan } from '../pricing/index.ts';
import type { GuestInput } from '../profiles/index.ts';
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
  type PropertyFixture,
  TEST_I18N,
  TEST_SETTINGS,
  type TestClock,
} from '../testing/index.ts';
import { describeDb } from '../testing/vitest.ts';

const d = (value: string) => value as IsoDate;
const stayOf = (checkIn: string, checkOut: string): Stay => ({
  checkIn: d(checkIn),
  checkOut: d(checkOut),
});
const two = { adults: 2, children: 0, rooms: 1 };

const guest = (n: number, locale: Locale = 'en'): GuestInput => ({
  givenName: 'Alex',
  familyName: `Guest${n}`,
  email: `guest${n}@example.com`,
  phone: '+1 415 555 0134',
  locale,
});

function codeOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof HotelError ? error.code : String(error)),
  );
}

interface Setup {
  db: HotelDb;
  clock: TestClock;
  port: FakePaymentPort;
  deps: PaymentDeps;
  fixture: PropertyFixture;
  roomTypeId: string;
  ratePlanId: string;
}

let n = 920;

/** One property on a fresh database: its top tier with `total` rooms a night over `range`. */
async function setup(
  database: () => { db: HotelDb; truncate(): Promise<void> },
  options: {
    total?: number;
    range?: Stay;
    checkInTime?: string;
    timezone?: string;
    now?: string;
    timeoutsApplied?: boolean;
  } = {},
): Promise<Setup> {
  const { db, truncate } = database();
  await truncate();
  n += 1;
  const fixture = buildPropertyFixture({
    n,
    property: {
      ...(options.checkInTime ? { checkInTime: options.checkInTime as never } : {}),
      ...(options.timezone ? { timezone: options.timezone } : {}),
    },
  });
  await insertPropertyFixture(db, fixture);
  const roomTypeId = fixture.roomTypes[0]?.id ?? '';
  const range = options.range ?? stayOf('2028-02-24', '2028-03-05');
  await insertInventory(db, {
    roomTypeId,
    from: range.checkIn,
    to: range.checkOut,
    total: options.total ?? 5,
  });
  const clock = createTestClock(options.now);
  const port = createFakePaymentPort({ clock, timeoutsApplied: options.timeoutsApplied });
  const deps = { ...createHotelDeps({ db, clock, settings: TEST_SETTINGS }), payments: port };
  return { db, clock, port, deps, fixture, roomTypeId, ratePlanId: fixture.ratePlans[0]?.id ?? '' };
}

async function book(s: Setup, stay: Stay, locale: Locale = 'en'): Promise<PlaceBookingResult> {
  const hold = await createHold(s.deps, {
    ratePlanId: s.ratePlanId,
    stay,
    occupancy: two,
    clientKey: null,
  });
  n += 1;
  return placeBooking(s.deps, {
    holdId: hold.id,
    guest: guest(n, locale),
    payment: { method: 'card', token: 'tok_spec' },
    acceptTerms: true,
  });
}

describeDb('guarantee: leap year', (database) => {
  it('accepts 29 February 2028 and refuses 29 February 2027 in every entry point', async () => {
    const s = await setup(database);
    expect(isLeapYear(2028)).toBe(true);
    expect(isLeapYear(2027)).toBe(false);
    expect(parseIsoDate('2028-02-29')).toBe('2028-02-29');
    const leapNight = await book(s, stayOf('2028-02-29', '2028-03-01'));
    expect(leapNight).toMatchObject({ outcome: 'confirmed', booking: { nights: 1 } });
    const invalid = stayOf('2027-02-29', '2027-03-01');
    expect(await codeOf(Promise.resolve().then(() => parseIsoDate('2027-02-29')))).toBe(
      'DATE_INVALID',
    );
    expect(
      await codeOf(
        createHold(s.deps, {
          ratePlanId: s.ratePlanId,
          stay: invalid,
          occupancy: two,
          clientKey: null,
        }),
      ),
    ).toBe('DATE_INVALID');
    expect(await codeOf(searchProperties(s.deps, { stay: invalid, occupancy: two }))).toBe(
      'DATE_INVALID',
    );
    expect(
      await codeOf(
        quoteRatePlan(s.db, { ratePlanId: s.ratePlanId, stay: invalid, occupancy: two }),
      ),
    ).toBe('DATE_INVALID');
  });

  it('prices and books stays crossing February without inventing a date', async () => {
    const s = await setup(database, { range: stayOf('2028-02-24', '2029-03-05') });
    const leap = await quoteRatePlan(s.db, {
      ratePlanId: s.ratePlanId,
      stay: stayOf('2028-02-27', '2028-03-02'),
      occupancy: two,
    });
    expect(
      leap.lines.filter((line) => line.kind === 'room_night').map((line) => line.date),
    ).toEqual(['2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01']);
    const common = stayOf('2029-02-27', '2029-03-02');
    expect(eachNight(common)).toEqual(['2029-02-27', '2029-02-28', '2029-03-01']);
    const booked = await book(s, common);
    expect(booked).toMatchObject({ outcome: 'confirmed', booking: { nights: 3 } });
    const [availability] = await getAvailability(s.deps, {
      roomTypeIds: [s.roomTypeId],
      stay: common,
    });
    expect(availability?.nights.map((night) => night.date)).toEqual(eachNight(common));
    expect(await findInventoryDrift(s.db)).toEqual([]);
  });
});

describeDb('guarantee: same-day booking', (database) => {
  it("books check-in today in the property's zone, even when the UTC date is still yesterday", async () => {
    // 2028-02-25 00:30 at UTC+12 is 2028-02-24 12:30 UTC.
    const s = await setup(database, { now: '2028-02-25T00:30:00+12:00' });
    const today = await book(s, stayOf('2028-02-25', '2028-02-26'));
    expect(today).toMatchObject({
      outcome: 'confirmed',
      booking: { stay: { checkIn: '2028-02-25' } },
    });
    expect(
      await codeOf(
        createHold(s.deps, {
          ratePlanId: s.ratePlanId,
          stay: stayOf('2028-02-24', '2028-02-25'),
          occupancy: two,
          clientKey: null,
        }),
      ),
    ).toBe('STAY_IN_PAST');
    s.clock.set('2028-02-25T23:59:00+12:00');
    expect(await book(s, stayOf('2028-02-25', '2028-02-26'))).toMatchObject({
      outcome: 'confirmed',
    });
  });

  it("books check-in today in the property's zone, even when the UTC date is already tomorrow", async () => {
    // 2028-02-25 23:30 in New York (EST) is 2028-02-26 04:30 UTC.
    const s = await setup(database, {
      timezone: 'America/New_York',
      now: '2028-02-25T23:30:00-05:00',
    });
    expect(await book(s, stayOf('2028-02-25', '2028-02-26'))).toMatchObject({
      outcome: 'confirmed',
      booking: {
        stay: { checkIn: '2028-02-25' },
        checkInAt: new Date('2028-02-25T15:00:00-05:00'),
      },
    });
    s.clock.set('2028-02-26T00:00:00-05:00');
    expect(
      await codeOf(
        createHold(s.deps, {
          ratePlanId: s.ratePlanId,
          stay: stayOf('2028-02-25', '2028-02-26'),
          occupancy: two,
          clientKey: null,
        }),
      ),
    ).toBe('STAY_IN_PAST');
  });
});

describeDb('guarantee: check-out must be after check-in', (database) => {
  it('refuses check-out before or equal to check-in, in search, quotes and holds', async () => {
    const s = await setup(database);
    for (const stay of [stayOf('2028-03-01', '2028-03-01'), stayOf('2028-03-02', '2028-03-01')]) {
      expect(await codeOf(searchProperties(s.deps, { stay, occupancy: two }))).toBe(
        'STAY_CHECKOUT_NOT_AFTER_CHECKIN',
      );
      expect(
        await codeOf(quoteRatePlan(s.db, { ratePlanId: s.ratePlanId, stay, occupancy: two })),
      ).toBe('STAY_CHECKOUT_NOT_AFTER_CHECKIN');
      expect(
        await codeOf(
          createHold(s.deps, { ratePlanId: s.ratePlanId, stay, occupancy: two, clientKey: null }),
        ),
      ).toBe('STAY_CHECKOUT_NOT_AFTER_CHECKIN');
    }
  });
});

describeDb('guarantee: race on the last room', (database) => {
  it('confirms exactly one of eight guests booking the last room at once', async () => {
    const s = await setup(database, { total: 1 });
    const stay = stayOf('2028-02-28', '2028-03-01');
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () =>
        book(s, stay).then(
          (result) => result.outcome,
          (error: unknown) => (error instanceof HotelError ? error.code : String(error)),
        ),
      ),
    );
    expect(outcomes.filter((outcome) => outcome === 'confirmed')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === 'INVENTORY_UNAVAILABLE')).toHaveLength(7);
    const days = await s.db.orm.public.InventoryDay.where({ roomTypeId: s.roomTypeId }).all();
    expect(days.every((day) => day.allocated <= day.total)).toBe(true);
    expect(await findInventoryDrift(s.db)).toEqual([]);
    const [left] = await getAvailability(s.deps, { roomTypeIds: [s.roomTypeId], stay });
    expect(left?.availableRooms).toBe(0);
  });
});

describeDb("guarantee: cancellation window in the property's zone", (database) => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it("charges a guest in UTC-8 by the property's clock: free at 48 hours before 15:00, 50% a minute later", async () => {
    process.env.TZ = 'America/Los_Angeles';
    const s = await setup(database);
    const stay = stayOf('2028-03-01', '2028-03-02');
    const first = await book(s, stay);
    const second = await book(s, stay);
    const admin = await createTestAdmin();
    // 2028-03-01 15:00 at UTC+12 - 48 h = 2028-02-28 15:00 there = 2028-02-27 19:00 in UTC-8.
    s.clock.set('2028-02-27T19:00:00-08:00');
    const free = await cancelBooking(s.deps, { bookingId: first.booking.id, admin });
    expect(free.evaluation).toMatchObject({ hoursBeforeCheckIn: 48, chargeBasisPoints: 0 });
    expect(free.booking.payment.refundedAmount).toBe(first.booking.quote.total);
    s.clock.set('2028-02-27T19:01:00-08:00');
    const half = await cancelBooking(s.deps, { bookingId: second.booking.id, admin });
    expect(half.evaluation).toMatchObject({ chargeBasisPoints: 5_000 });
    expect(half.evaluation.fee).toBe(Math.floor(second.booking.quote.total / 2));
  });

  it("counts a check-in just after midnight on the property's calendar, a day ahead of UTC-8", async () => {
    process.env.TZ = 'America/Los_Angeles';
    const s = await setup(database, { checkInTime: '00:30' });
    const placed = await book(s, stayOf('2028-03-01', '2028-03-02'), 'en');
    const { booking } = placed;
    // 2028-03-01 00:30 at UTC+12 is still 29 February in UTC and in UTC-8.
    expect(booking.checkInAt).toEqual(new Date('2028-02-29T04:30:00-08:00'));
    const deadline = freeCancellationDeadline(booking.policy.snapshot);
    // 48 hours before is 28 February 00:30 there (29 February exists), 27 February in UTC-8.
    expect(deadline).toEqual(new Date('2028-02-28T00:30:00+12:00'));
    const zone = s.fixture.property.timezone;
    expect(booking.policy.text).toContain(formatDateTime(deadline ?? new Date(0), zone, 'en'));
    expect(booking.policy.text).toContain('Mon, Feb 28, 2028, 12:30 AM');
    expect((await getBooking(s.deps, booking.id)).policy.text).toBe(booking.policy.text);
    const admin = await createTestAdmin();
    s.clock.set('2028-02-27T04:30:00-08:00');
    const other = await book(s, stayOf('2028-03-01', '2028-03-02'));
    const free = await cancelBooking(s.deps, { bookingId: booking.id, admin });
    expect(free.evaluation).toMatchObject({
      chargeBasisPoints: 0,
      refund: booking.quote.total,
    });
    s.clock.set('2028-02-27T04:31:00-08:00');
    const late = await cancelBooking(s.deps, { bookingId: other.booking.id, admin });
    expect(late.evaluation.chargeBasisPoints).toBe(5_000);
  });
});

describeDb('guarantee: cancellation windows across a daylight-saving change', (database) => {
  it('measures windows in elapsed hours, so the deadline moves an hour on the wall clock', async () => {
    // New York moves to EDT at 02:00 on 2028-03-12. Check-in 2028-03-13 15:00 EDT is 19:00Z, and
    // 48 hours before is 2028-03-11 19:00Z, which is 14:00 EST on the wall.
    const s = await setup(database, {
      timezone: 'America/New_York',
      range: stayOf('2028-03-10', '2028-03-20'),
    });
    const stay = stayOf('2028-03-13', '2028-03-14');
    const first = await book(s, stay);
    const second = await book(s, stay);
    const { snapshot } = first.booking.policy;
    expect(first.booking.checkInAt).toEqual(new Date('2028-03-13T15:00:00-04:00'));
    expect(freeCancellationDeadline(snapshot)).toEqual(new Date('2028-03-11T14:00:00-05:00'));
    expect(first.booking.policy.text).toContain('Sat, Mar 11, 2028, 2:00 PM');
    const admin = await createTestAdmin();
    s.clock.set('2028-03-11T19:00:00Z');
    const free = await cancelBooking(s.deps, { bookingId: first.booking.id, admin });
    expect(free.evaluation).toMatchObject({ hoursBeforeCheckIn: 48, chargeBasisPoints: 0 });
    s.clock.set('2028-03-11T19:01:00Z');
    const half = await cancelBooking(s.deps, { bookingId: second.booking.id, admin });
    expect(half.evaluation.chargeBasisPoints).toBe(5_000);
  });

  it('books a check-in time that the change skips at the first instant after it', async () => {
    const s = await setup(database, {
      timezone: 'America/New_York',
      checkInTime: '02:30',
      range: stayOf('2028-03-10', '2028-03-20'),
    });
    const placed = await book(s, stayOf('2028-03-12', '2028-03-13'));
    // 02:30 does not exist on 2028-03-12; it moves forward by the gap to 03:30 EDT.
    expect(placed.booking.checkInAt).toEqual(new Date('2028-03-12T03:30:00-04:00'));
    expect(placed.booking.nights).toBe(1);
  });
});

describeDb('guarantee: inventory hold expiry', (database) => {
  it('frees an abandoned hold at expiry, refuses to book it, and the sweep releases it', async () => {
    const s = await setup(database, { total: 1 });
    const stay = stayOf('2028-02-28', '2028-03-01');
    const hold = await createHold(s.deps, {
      ratePlanId: s.ratePlanId,
      stay,
      occupancy: two,
      clientKey: null,
    });
    const available = async () =>
      (await getAvailability(s.deps, { roomTypeIds: [s.roomTypeId], stay }))[0]?.availableRooms;
    expect(await available()).toBe(0);
    s.clock.advance({ minutes: s.deps.settings.holdMinutes, seconds: 1 });
    expect(await available()).toBe(1);
    expect(
      await codeOf(
        placeBooking(s.deps, {
          holdId: hold.id,
          guest: guest(1),
          payment: { method: 'card' },
          acceptTerms: true,
        }),
      ),
    ).toBe('HOLD_EXPIRED');
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    expect(await getHold(s.deps, hold.id)).toMatchObject({
      status: 'released',
      releaseReason: 'expired',
    });
    expect(await book(s, stay)).toMatchObject({ outcome: 'confirmed' });
    expect(await findInventoryDrift(s.db)).toEqual([]);
  });
});

describeDb('guarantee: mocked payment success, decline and timeout via the port', (database) => {
  it('confirms a success, keeps a declined booking pending, and retries a timeout without a second charge', async () => {
    const s = await setup(database, { timeoutsApplied: true });
    const stay = stayOf('2028-02-28', '2028-03-01');
    const success = await book(s, stay);
    expect(success).toMatchObject({
      outcome: 'confirmed',
      booking: { status: 'confirmed', payment: { paidAmount: success.booking.quote.total } },
    });

    s.port.queue('authorize', 'declined');
    const declined = await book(s, stay);
    expect(declined).toMatchObject({
      outcome: 'declined',
      declineCode: 'card_declined',
      booking: { status: 'pending' },
    });

    s.port.queue('authorize', 'timeout');
    const timedOut = await book(s, stay);
    expect(timedOut).toMatchObject({ outcome: 'pending', reason: 'timeout' });
    const retried = await retryPayment(s.deps, { bookingId: timedOut.booking.id });
    expect(retried).toMatchObject({ outcome: 'confirmed' });
    const key = paymentIdempotencyKey(timedOut.booking.id, 'authorize', 1);
    expect(
      s.port.calls.filter((call) => call.idempotencyKey === key).map((c) => c.operation),
    ).toEqual(['authorize', 'retrieve']);
    expect(s.port.applied('authorize').filter((applied) => applied === key)).toHaveLength(1);
  });
});

describe("guarantee: the site's languages", () => {
  describeDb('policy text stored with the booking', (database) => {
    let s: Setup;
    beforeAll(async () => {
      s = await setup(database, { total: 10 });
    });

    it('stores the policy text in each site language, a language without copy in English, with no broken CJK', async () => {
      const scripts: Record<Locale, RegExp> = {
        en: /^[\x20-\x7e\n]+$/,
        ja: /[\u3040-\u30ff]/,
        'zh-CN': /免费取消/,
        'zh-TW': /免費取消/,
        ko: /[\uac00-\ud7a3]/,
        fr: /^[\x20-\x7e\n]+$/,
      };
      const i18n = i18nFor(s.deps.settings);
      const traditionalOnly = /[費時間應]/;
      const simplifiedOnly = /[费时间应]/;
      for (const locale of TEST_I18N.locales) {
        const { booking } = await book(s, stayOf('2028-03-01', '2028-03-03'), locale);
        const stored = (await getBooking(s.deps, booking.id)).policy;
        expect(stored.locale).toBe(locale === 'fr' ? 'en' : locale);
        expect(stored.text).toBe(renderPolicyText(stored.snapshot, locale, i18n));
        expect(stored.text).not.toContain('\ufffd');
        expect(stored.text).toBe(stored.text.normalize('NFC'));
        expect(stored.text).toMatch(scripts[locale] ?? /^$/);
        if (locale === 'zh-CN') expect(stored.text).not.toMatch(traditionalOnly);
        if (locale === 'zh-TW') expect(stored.text).not.toMatch(simplifiedOnly);
      }
    });
  });
});
