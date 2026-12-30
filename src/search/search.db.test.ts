import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createHotelDeps, type HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, PolicySnapshot, Stay } from '../core/types.ts';
import { addDays, eachNight, hotelLocalToInstant } from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { insertBookingFixture } from '../testing/bookings.ts';
import { createTestClock, FIXED_NOW } from '../testing/clock.ts';
import { insertAmenities, insertPropertyContent } from '../testing/content.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  type PropertyFixture,
  sameText,
} from '../testing/fixtures.ts';
import { expireHoldNow } from '../testing/holds.ts';
import { fixtureId } from '../testing/ids.ts';
import { describeDb } from '../testing/vitest.ts';
import { getPropertyCalendar } from './calendar.ts';
import { listProperties } from './list.ts';
import { getPropertyDetail, getRatingSummary, listReviews } from './property.ts';
import { searchProperties } from './search.ts';

// S1 (pricing, cancellation) is built in parallel: each call goes to the real function and falls
// back to a stand-in of its contract only while the real one is still a stub.
const { preferReal } = vi.hoisted(() => {
  const stub = (error: unknown) =>
    error instanceof Error && error.message.startsWith('not implemented:');
  function preferReal<A extends unknown[], R>(
    real: (...args: A) => R,
    standIn: (...args: A) => R,
  ): (...args: A) => R {
    return (...args) => {
      try {
        const result = real(...args);
        if (!(result instanceof Promise)) return result;
        return result.catch((error: unknown) => {
          if (stub(error)) return standIn(...args);
          throw error;
        }) as R;
      } catch (error) {
        if (stub(error)) return standIn(...args);
        throw error;
      }
    };
  }
  return { preferReal };
});

vi.mock('../pricing/quote.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pricing/quote.ts')>();
  return {
    ...real,
    consumptionTax: preferReal(real.consumptionTax, (taxable: number, basisPoints: number) =>
      Math.floor((taxable * basisPoints) / 10_000),
    ),
  };
});

vi.mock('../cancellation/policy.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../cancellation/policy.ts')>();
  const { hotelLocalToInstant } = await import('../dates/calendar.ts');
  return {
    ...real,
    buildPolicySnapshot: preferReal(real.buildPolicySnapshot, (input) => ({
      version: 1 as const,
      refundable: input.refundable,
      policyCode: input.policyCode,
      rules: [...input.rules].sort((a, b) => b.hoursBeforeCheckIn - a.hoursBeforeCheckIn),
      timezone: 'Asia/Tokyo' as const,
      checkIn: input.checkIn,
      checkInTime: input.checkInTime,
      checkInAt: hotelLocalToInstant(input.checkIn, input.checkInTime).toISOString(),
    })),
  };
});

vi.mock('../pricing/load.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pricing/load.ts')>();
  const { HotelError } = await import('../core/errors.ts');
  const { eachNight } = await import('../dates/calendar.ts');
  const standIn: typeof real.quoteRatePlan = async (db, { ratePlanId, stay, occupancy }) => {
    const orm = db.orm.public;
    const plan = await orm.RatePlan.where({ id: ratePlanId }).include('rateDays').first();
    if (!plan) throw new HotelError('RATE_PLAN_NOT_FOUND');
    const room = await orm.RoomType.where({ id: plan.roomTypeId }).first();
    const property = await orm.Property.where({ id: room?.propertyId ?? '' }).first();
    const fees = await orm.PropertyFee.where({ propertyId: property?.id ?? '' }).all();
    const nights = eachNight(stay);
    const guests = occupancy.adults + occupancy.children;
    const roomLines = nights.map((date) => {
      const rate =
        plan.rateDays.find((day) => day.date === date)?.nightlyRateYen ?? plan.nightlyRateYen;
      return {
        kind: 'room_night' as const,
        code: 'room',
        name: null,
        date,
        quantity: occupancy.rooms,
        unitYen: rate,
        amountYen: rate * occupancy.rooms,
        taxable: true,
      };
    });
    const feeLines = fees.map((fee) => {
      const quantity =
        fee.kind === 'per_stay'
          ? 1
          : fee.kind === 'per_night'
            ? nights.length * occupancy.rooms
            : nights.length * guests;
      return {
        kind: 'fee' as const,
        code: fee.code,
        name: fee.name,
        date: null,
        quantity,
        unitYen: fee.amountYen,
        amountYen: fee.amountYen * quantity,
        taxable: fee.taxable,
      };
    });
    const roomSubtotalYen = roomLines.reduce((sum, line) => sum + line.amountYen, 0);
    const feesYen = feeLines.reduce((sum, line) => sum + line.amountYen, 0);
    const taxableYen = [...roomLines, ...feeLines]
      .filter((l) => l.taxable)
      .reduce((s, l) => s + l.amountYen, 0);
    const taxBasisPoints = property?.consumptionTaxBasisPoints ?? 1000;
    const taxYen = Math.floor((taxableYen * taxBasisPoints) / 10_000);
    return {
      version: 1,
      currency: 'JPY',
      nights: nights.length,
      rooms: occupancy.rooms,
      lines: [
        ...roomLines,
        ...feeLines,
        {
          kind: 'consumption_tax',
          code: 'consumption_tax',
          name: null,
          date: null,
          quantity: 1,
          unitYen: taxYen,
          amountYen: taxYen,
          taxable: false,
        },
      ],
      roomSubtotalYen,
      feesYen,
      taxableYen,
      taxYen,
      totalYen: roomSubtotalYen + feesYen + taxYen,
      taxBasisPoints,
      taxRounding: 'floor',
    };
  };
  const quote = preferReal(real.quoteRatePlan, standIn);
  return { ...real, quoteRatePlan: vi.fn(quote), defaultQuote: quote };
});

const d = (value: string) => value as IsoDate;
const stayOf = (checkIn: string, checkOut: string): Stay => ({
  checkIn: d(checkIn),
  checkOut: d(checkOut),
});
const two = { adults: 2, children: 0, rooms: 1 };

const okinawa = {
  code: 'okinawa',
  name: { en: 'Okinawa', ja: '沖縄', zhCN: '冲绳', zhTW: '沖繩', ko: '오키나와' },
  sortOrder: 0,
};
const miyako = { code: 'miyako', name: sameText('Miyako'), sortOrder: 1 };
const chatan = {
  code: 'chatan',
  name: { en: 'Chatan', ja: '北谷', zhCN: '北谷', zhTW: '北谷', ko: '차탄' },
  sortOrder: 1,
};
const naha = { code: 'naha', name: sameText('Naha'), sortOrder: 0 };
const miyakojima = { code: 'miyakojima', name: sameText('Miyakojima'), sortOrder: 0 };

function depsFor(
  db: HotelDb,
  now: string = FIXED_NOW,
  settings: Partial<HotelDeps['settings']> = {},
): HotelDeps {
  return createHotelDeps({ db, clock: createTestClock(now), settings });
}

function roomOf(fixture: PropertyFixture, tierCode: string) {
  const tier = fixture.tiers.find((entry) => entry.code === tierCode);
  const room = fixture.roomTypes.find((entry) => entry.tierId === tier?.id);
  if (!room) throw new Error(`no room for ${tierCode}`);
  return room;
}

/** A confirmed booking of `rooms` rooms, priced by hand (the booking flow is another section's). */
async function book(
  db: HotelDb,
  n: number,
  fixture: PropertyFixture,
  roomTypeId: string,
  stay: Stay,
  rooms: number,
) {
  const ratePlan = fixture.ratePlans.find(
    (plan) => plan.roomTypeId === roomTypeId && plan.refundable,
  );
  if (!ratePlan) throw new Error('fixture shape');
  const nights = eachNight(stay).length;
  const roomSubtotalYen = ratePlan.nightlyRateYen * nights * rooms;
  const taxYen = Math.floor(roomSubtotalYen / 10);
  const quote: PriceQuote = {
    version: 1,
    currency: 'JPY',
    nights,
    rooms,
    lines: [],
    roomSubtotalYen,
    feesYen: 0,
    taxableYen: roomSubtotalYen,
    taxYen,
    totalYen: roomSubtotalYen + taxYen,
    taxBasisPoints: 1000,
    taxRounding: 'floor',
  };
  const snapshot: PolicySnapshot = {
    version: 1,
    refundable: true,
    policyCode: fixture.policy.code,
    rules: fixture.policy.rules,
    timezone: 'Asia/Tokyo',
    checkIn: stay.checkIn,
    checkInTime: '15:00',
    checkInAt: hotelLocalToInstant(stay.checkIn, '15:00').toISOString(),
  };
  return insertBookingFixture(db, {
    n,
    propertyId: fixture.property.id,
    roomTypeId,
    ratePlanId: ratePlan.id,
    stay,
    occupancy: { adults: rooms, children: 0, rooms },
    guest: {
      email: `guest${n}@example.com`,
      givenName: 'Aiko',
      familyName: 'Sato',
      givenNameLatin: 'Aiko',
      familyNameLatin: 'Sato',
      phoneE164: '+819012345678',
      phoneCountry: 'JP',
      locale: 'ja',
    },
    quote,
    policy: { snapshot, text: 'Free cancellation until 48 hours before check-in.' },
    reference: `TEST${String(n).padStart(6, '0')}`,
    confirmedAt: new Date(FIXED_NOW),
  });
}

/** An active hold of `rooms` rooms on each date, written the way createHold leaves it. */
async function holdRooms(
  db: HotelDb,
  fixture: PropertyFixture,
  roomTypeId: string,
  dates: IsoDate[],
  rooms: number,
  expiresAt: Date,
) {
  const orm = db.orm.public;
  const ratePlan = fixture.ratePlans.find((plan) => plan.roomTypeId === roomTypeId);
  if (!ratePlan || dates.length === 0) throw new Error('fixture shape');
  const hold = await orm.Hold.create({
    propertyId: fixture.property.id,
    roomTypeId,
    ratePlanId: ratePlan.id,
    checkIn: dates[0] as IsoDate,
    checkOut: addDays(dates.at(-1) as IsoDate, 1),
    rooms,
    adults: rooms,
    children: 0,
    quotedTotalYen: 1,
    status: 'active',
    expiresAt,
  });
  for (const date of dates) {
    const day = await orm.InventoryDay.where({ roomTypeId, date }).first();
    if (!day) throw new Error(`no inventory on ${date}`);
    await orm.InventoryDay.where({ id: day.id }).updateFirst({ allocated: day.allocated + rooms });
    await orm.NightAllocation.create({
      inventoryDayId: day.id,
      holdId: hold.id,
      date,
      rooms,
      expiresAt,
    });
  }
  return hold.id;
}

async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return error instanceof HotelError ? error.code : `not a HotelError: ${String(error)}`;
  }
}

const ladder = [
  { code: 'suite', kind: 'suite' as const },
  { code: 'deluxe', kind: 'deluxe' as const },
  { code: 'standard', kind: 'standard' as const },
];

describeDb('searchProperties', (database) => {
  // Chatan: Double King > suite > deluxe > standard. Naha: Double King > standard, one room each.
  // Miyako: Double King > deluxe. Areas sort Naha before Chatan; regions Okinawa before Miyako.
  const chatanStay = buildPropertyFixture({
    n: 101,
    slug: 'chatan-stay',
    region: okinawa,
    area: chatan,
    lowerTiers: ladder,
  });
  const nahaStay = buildPropertyFixture({
    n: 102,
    slug: 'naha-stay',
    region: okinawa,
    area: naha,
    lowerTiers: ['standard'],
  });
  const miyakoStay = buildPropertyFixture({
    n: 103,
    slug: 'miyako-stay',
    region: miyako,
    area: miyakojima,
    lowerTiers: [{ code: 'deluxe', kind: 'deluxe' }],
  });
  const closed = buildPropertyFixture({
    n: 104,
    slug: 'closed-stay',
    region: okinawa,
    area: chatan,
  });
  const from = d('2026-12-29');
  const to = d('2028-04-01');

  beforeAll(async () => {
    const { db } = database();
    for (const fixture of [chatanStay, nahaStay, miyakoStay, closed])
      await insertPropertyFixture(db, fixture);
    await db.orm.public.Property.where({ id: closed.property.id }).updateFirst({ active: false });
    const totals: Array<[PropertyFixture, number[]]> = [
      [chatanStay, [2, 5, 5, 5]],
      [nahaStay, [1, 1]],
      [miyakoStay, [3, 3]],
      [closed, [5, 5]],
    ];
    await insertInventory(
      db,
      totals.flatMap(([fixture, list]) =>
        fixture.roomTypes.map((room, index) => ({
          roomTypeId: room.id,
          from,
          to,
          total: list[index] ?? 0,
        })),
      ),
    );
    // Naha is fully booked on 3 and 4 March 2028.
    for (const [index, room] of nahaStay.roomTypes.entries()) {
      await book(db, 1020 + index, nahaStay, room.id, stayOf('2028-03-03', '2028-03-05'), 1);
    }
    await insertPropertyContent(db, {
      propertyId: chatanStay.property.id,
      photos: [
        {
          id: fixtureId('photo', 1011),
          roomTypeId: roomOf(chatanStay, 'double_king').id,
          src: '/rooms/dk.jpg',
          width: 800,
          height: 600,
          alt: sameText('Room'),
          sortOrder: -5,
        },
        {
          id: fixtureId('photo', 1012),
          src: '/chatan/second.jpg',
          width: 800,
          height: 600,
          alt: sameText('Second'),
          sortOrder: 3,
        },
        {
          id: fixtureId('photo', 1013),
          src: '/chatan/cover.jpg',
          width: 1600,
          height: 900,
          alt: sameText('Cover'),
          sortOrder: 1,
        },
      ],
      reviews: [
        {
          id: fixtureId('review', 1011),
          source: 'sample',
          rating: 9,
          locale: 'zh-TW',
          body: '很棒',
          authorDisplayName: 'Mei',
          publishedAt: new Date('2028-01-01T00:00:00Z'),
        },
        {
          id: fixtureId('review', 1012),
          source: 'verified',
          rating: 8,
          locale: 'ko',
          body: '좋아요',
          authorDisplayName: 'Jisoo',
          publishedAt: new Date('2028-01-02T00:00:00Z'),
        },
      ],
    });
  });

  it('accepts stays across 29 February 2028 and refuses 2027-02-29', async () => {
    const deps = depsFor(database().db);
    const result = await searchProperties(deps, {
      stay: stayOf('2028-02-28', '2028-03-01'),
      occupancy: two,
    });
    expect(result.hits.map((hit) => hit.slug)).toEqual(['naha-stay', 'chatan-stay', 'miyako-stay']);
    for (const hit of result.hits) {
      for (const offer of hit.offers) {
        expect(offer.ratePlans.length).toBeGreaterThan(0);
        for (const plan of offer.ratePlans) {
          expect(plan.quote.nights).toBe(2);
          expect(plan.policy.checkIn).toBe('2028-02-28');
        }
      }
    }
    expect(
      await codeOf(() =>
        searchProperties(deps, { stay: stayOf('2027-02-28', '2027-02-29'), occupancy: two }),
      ),
    ).toBe('DATE_INVALID');
  });

  it('books the leap-day stay from 2026-12-29 under the default settings, within the horizon only', async () => {
    const deps = depsFor(database().db, '2026-12-29T03:00:00.000Z');
    expect(deps.settings.bookingHorizonDays).toBe(540);
    const result = await searchProperties(deps, {
      stay: stayOf('2028-02-28', '2028-03-01'),
      occupancy: two,
    });
    expect(result.hits).toHaveLength(3);
    expect(
      await codeOf(() =>
        searchProperties(deps, { stay: stayOf('2028-06-22', '2028-06-23'), occupancy: two }),
      ),
    ).toBe('STAY_TOO_FAR_AHEAD');
    expect(
      await codeOf(() =>
        searchProperties(deps, { stay: stayOf('2026-12-28', '2026-12-30'), occupancy: two }),
      ),
    ).toBe('STAY_IN_PAST');
    const sameDay = await searchProperties(deps, {
      stay: stayOf('2026-12-29', '2026-12-30'),
      occupancy: two,
    });
    expect(sameDay.hits.length).toBe(3);
  });

  it('keeps the minimum tier class or better: suite keeps the suite and Double King only', async () => {
    const deps = depsFor(database().db);
    const result = await searchProperties(deps, {
      stay: stayOf('2028-03-10', '2028-03-12'),
      occupancy: two,
      minTier: 'suite',
    });
    const offers = Object.fromEntries(
      result.hits.map((hit) => [hit.slug, hit.offers.map((offer) => offer.tier.kind)]),
    );
    expect(offers).toEqual({
      'naha-stay': ['double_king'],
      'chatan-stay': ['double_king', 'suite'],
      'miyako-stay': ['double_king'],
    });
    const all = await searchProperties(deps, {
      stay: stayOf('2028-03-10', '2028-03-12'),
      occupancy: two,
    });
    const chatanHit = all.hits.find((hit) => hit.slug === 'chatan-stay');
    expect(chatanHit?.offers.map((offer) => [offer.tier.rank, offer.tier.kind])).toEqual([
      [0, 'double_king'],
      [1, 'suite'],
      [2, 'deluxe'],
      [3, 'standard'],
    ]);
    const deluxe = await searchProperties(deps, {
      stay: stayOf('2028-03-10', '2028-03-12'),
      occupancy: two,
      minTier: 'deluxe',
    });
    expect(
      deluxe.hits.find((hit) => hit.slug === 'miyako-stay')?.offers.map((o) => o.tier.kind),
    ).toEqual(['double_king', 'deluxe']);
    expect(
      await codeOf(() =>
        searchProperties(deps, {
          stay: stayOf('2028-03-10', '2028-03-12'),
          occupancy: two,
          minTier: 'penthouse' as never,
        }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('leaves out fully booked properties and room types without rooms on every night', async () => {
    const deps = depsFor(database().db);
    for (const stay of [
      stayOf('2028-03-03', '2028-03-05'),
      stayOf('2028-03-04', '2028-03-06'),
      stayOf('2028-03-02', '2028-03-04'),
    ]) {
      const result = await searchProperties(deps, { stay, occupancy: two });
      expect(result.hits.map((hit) => hit.slug)).toEqual(['chatan-stay', 'miyako-stay']);
    }
    const after = await searchProperties(deps, {
      stay: stayOf('2028-03-05', '2028-03-06'),
      occupancy: two,
    });
    expect(after.hits.map((hit) => hit.slug)).toContain('naha-stay');
    const beyondInventory = await searchProperties(deps, {
      stay: stayOf('2028-03-31', '2028-04-02'),
      occupancy: two,
    });
    expect(beyondInventory.hits).toEqual([]);
  });

  it('labels a room scarce only from real inventory at or below the threshold', async () => {
    const { db } = database();
    const deps = depsFor(db);
    const stay = stayOf('2028-03-15', '2028-03-17');
    const offerOf = async (tier: string) =>
      (await searchProperties(deps, { stay, occupancy: two })).hits
        .find((hit) => hit.slug === 'chatan-stay')
        ?.offers.find((offer) => offer.tier.code === tier);
    expect(await offerOf('double_king')).toMatchObject({ availableRooms: 2, scarce: true });
    expect(await offerOf('suite')).toMatchObject({ availableRooms: 5, scarce: false });
    const holdId = await holdRooms(
      db,
      chatanStay,
      roomOf(chatanStay, 'suite').id,
      [d('2028-03-16')],
      3,
      new Date(Date.parse(FIXED_NOW) + 15 * 60_000),
    );
    expect(await offerOf('suite')).toMatchObject({ availableRooms: 2, scarce: true });
    await expireHoldNow(db, holdId, new Date(FIXED_NOW));
    expect(await offerOf('suite')).toMatchObject({ availableRooms: 5, scarce: false });
    const strict = await searchProperties(depsFor(db, FIXED_NOW, { scarcityThreshold: 1 }), {
      stay,
      occupancy: two,
    });
    expect(strict.hits.find((hit) => hit.slug === 'chatan-stay')?.offers[0]).toMatchObject({
      availableRooms: 2,
      scarce: false,
    });
  });

  it('fits the occupancy per room and needs occupancy.rooms rooms free', async () => {
    const deps = depsFor(database().db);
    const stay = stayOf('2028-03-10', '2028-03-11');
    const five = await searchProperties(deps, {
      stay,
      occupancy: { adults: 4, children: 1, rooms: 1 },
    });
    expect(five.hits).toEqual([]);
    const fourInOne = await searchProperties(deps, {
      stay,
      occupancy: { adults: 3, children: 1, rooms: 1 },
    });
    expect(fourInOne.hits.flatMap((hit) => hit.offers.map((offer) => offer.tier.kind))).toEqual([
      'double_king',
      'double_king',
      'double_king',
    ]);
    const twoRooms = await searchProperties(deps, {
      stay,
      occupancy: { adults: 4, children: 1, rooms: 2 },
    });
    expect(
      twoRooms.hits.map((hit) => [hit.slug, hit.offers.map((offer) => offer.tier.kind)]),
    ).toEqual([
      ['chatan-stay', ['double_king']],
      ['miyako-stay', ['double_king']],
    ]);
    expect(
      await codeOf(() =>
        searchProperties(deps, { stay, occupancy: { adults: 2, children: 0, rooms: 5 } }),
      ),
    ).toBe('OCCUPANCY_INVALID');
    expect(
      await codeOf(() =>
        searchProperties(deps, { stay, occupancy: { adults: 0, children: 2, rooms: 1 } }),
      ),
    ).toBe('OCCUPANCY_INVALID');
    // No more rooms than guests, as createHold requires.
    const emptyRoom = await searchProperties(deps, {
      stay,
      occupancy: { adults: 1, children: 0, rooms: 2 },
    }).catch((error: unknown) => error);
    expect(emptyRoom).toMatchObject({
      code: 'OCCUPANCY_INVALID',
      details: { issues: [{ path: 'rooms', code: 'OCCUPANCY_INVALID' }] },
    });
    const withChild = await searchProperties(deps, {
      stay,
      occupancy: { adults: 1, children: 1, rooms: 2 },
    });
    expect(withChild.hits.length).toBeGreaterThan(0);
  });

  it('filters by region and area and names them from the Region and Area tables', async () => {
    const deps = depsFor(database().db);
    const stay = stayOf('2028-03-10', '2028-03-11');
    const inMiyako = await searchProperties(deps, { region: 'miyako', stay, occupancy: two });
    expect(inMiyako.hits.map((hit) => hit.slug)).toEqual(['miyako-stay']);
    const inNaha = await searchProperties(deps, {
      region: 'okinawa',
      area: 'naha',
      stay,
      occupancy: two,
    });
    expect(inNaha.hits.map((hit) => hit.slug)).toEqual(['naha-stay']);
    const hit = (
      await searchProperties(deps, { region: 'okinawa', area: 'chatan', stay, occupancy: two })
    ).hits[0];
    expect(hit?.region).toEqual({ code: 'okinawa', name: okinawa.name });
    expect(hit?.area).toEqual({ code: 'chatan', name: chatan.name });
    expect(hit?.slug).toBe('chatan-stay');
    expect(
      await searchProperties(deps, { region: 'miyako', area: 'chatan', stay, occupancy: two }),
    ).toMatchObject({ hits: [] });
    const areaAlone = await searchProperties(deps, { area: 'chatan', stay, occupancy: two }).catch(
      (error: unknown) => error,
    );
    expect(areaAlone).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'area', code: 'VALIDATION_FAILED' }] },
    });
    // Postgres refuses U+0000 in text: a code with one is a bad request, not a database error.
    const unstorable = await searchProperties(deps, {
      region: 'oki\u0000nawa',
      area: 'cha\u0000tan',
      stay,
      occupancy: two,
    }).catch((error: unknown) => error);
    expect(unstorable).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [
          { path: 'region', code: 'VALIDATION_FAILED' },
          { path: 'area', code: 'VALIDATION_FAILED' },
        ],
      },
    });
  });

  it('shows the cheapest total, the cover photo and the rating on a hit', async () => {
    const deps = depsFor(database().db);
    const result = await searchProperties(deps, {
      stay: stayOf('2028-03-10', '2028-03-12'),
      occupancy: two,
    });
    for (const hit of result.hits) {
      const totals = hit.offers.flatMap((offer) =>
        offer.ratePlans.map((plan) => plan.quote.totalYen),
      );
      expect(hit.fromTotalYen).toBe(Math.min(...totals));
      for (const offer of hit.offers) {
        const sorted = [...offer.ratePlans].sort((a, b) => a.quote.totalYen - b.quote.totalYen);
        expect(offer.ratePlans.map((plan) => plan.code)).toEqual(sorted.map((plan) => plan.code));
      }
    }
    const chatanHit = result.hits.find((hit) => hit.slug === 'chatan-stay');
    expect(chatanHit?.photo).toEqual({
      src: '/chatan/cover.jpg',
      width: 1600,
      height: 900,
      alt: sameText('Cover'),
    });
    expect(chatanHit?.rating).toEqual({ average: 8.5, count: 2, includesSamples: true });
    expect(result.hits.find((hit) => hit.slug === 'naha-stay')).toMatchObject({
      photo: null,
      rating: null,
    });
    const policy = chatanHit?.offers[0]?.ratePlans.find((plan) => plan.refundable)?.policy;
    expect(policy).toMatchObject({ refundable: true, policyCode: 'flex48', checkInTime: '15:00' });
    const nonref = chatanHit?.offers[0]?.ratePlans.find((plan) => !plan.refundable)?.policy;
    expect(nonref).toMatchObject({ refundable: false, policyCode: null, rules: [] });
  });

  it('drops a rate plan whose nights have no rate, and a room type left with none', async () => {
    const deps = depsFor(database().db);
    const flexSuite = chatanStay.ratePlans.find(
      (plan) => plan.roomTypeId === roomOf(chatanStay, 'suite').id && plan.refundable,
    );
    const suiteIds = chatanStay.ratePlans
      .filter((plan) => plan.roomTypeId === roomOf(chatanStay, 'suite').id)
      .map((plan) => plan.id);
    const { defaultQuote } = (await import('../pricing/load.ts')) as unknown as {
      defaultQuote: typeof quoteRatePlan;
    };
    vi.mocked(quoteRatePlan).mockImplementation(async (db, request) => {
      if (request.ratePlanId === flexSuite?.id) throw new HotelError('RATE_NOT_AVAILABLE');
      return defaultQuote(db, request);
    });
    try {
      const chatanHit = (
        await searchProperties(deps, { stay: stayOf('2028-03-10', '2028-03-11'), occupancy: two })
      ).hits.find((hit) => hit.slug === 'chatan-stay');
      expect(
        chatanHit?.offers
          .find((offer) => offer.tier.code === 'suite')
          ?.ratePlans.map((plan) => plan.code),
      ).toEqual(['nonref']);
      vi.mocked(quoteRatePlan).mockImplementation(async (db, request) => {
        if (suiteIds.includes(request.ratePlanId)) throw new HotelError('RATE_NOT_AVAILABLE');
        return defaultQuote(db, request);
      });
      const without = (
        await searchProperties(deps, { stay: stayOf('2028-03-10', '2028-03-11'), occupancy: two })
      ).hits.find((hit) => hit.slug === 'chatan-stay');
      expect(without?.offers.map((offer) => offer.tier.code)).toEqual([
        'double_king',
        'deluxe',
        'standard',
      ]);
      vi.mocked(quoteRatePlan).mockImplementation(async () => {
        throw new HotelError('RATE_PLAN_NOT_FOUND');
      });
      expect(
        await codeOf(() =>
          searchProperties(deps, { stay: stayOf('2028-03-10', '2028-03-11'), occupancy: two }),
        ),
      ).toBe('RATE_PLAN_NOT_FOUND');
    } finally {
      vi.mocked(quoteRatePlan).mockImplementation(defaultQuote);
    }
  });

  describe('getPropertyDetail', () => {
    beforeAll(async () => {
      const { db } = database();
      await insertAmenities(db, [
        {
          id: fixtureId('amenity', 11),
          code: 'wifi',
          icon: 'wifi',
          name: sameText('Wi-Fi'),
          sortOrder: 2,
        },
        {
          id: fixtureId('amenity', 12),
          code: 'kitchen',
          icon: 'kitchen',
          name: sameText('Kitchen'),
          sortOrder: 1,
        },
        {
          id: fixtureId('amenity', 13),
          code: 'balcony',
          icon: 'balcony',
          name: sameText('Balcony'),
          sortOrder: 1,
        },
      ]);
      await insertPropertyContent(db, {
        propertyId: miyakoStay.property.id,
        amenityCodes: ['wifi', 'kitchen', 'balcony'],
        roomTypeAmenityCodes: { [roomOf(miyakoStay, 'double_king').id]: ['wifi', 'kitchen'] },
        photos: [
          {
            id: fixtureId('photo', 1031),
            src: '/miyako/b.jpg',
            width: 10,
            height: 10,
            alt: sameText('B'),
            sortOrder: 2,
          },
          {
            id: fixtureId('photo', 1032),
            src: '/miyako/a.jpg',
            width: 10,
            height: 10,
            alt: sameText('A'),
            sortOrder: 1,
          },
          {
            id: fixtureId('photo', 1033),
            roomTypeId: roomOf(miyakoStay, 'deluxe').id,
            src: '/miyako/room.jpg',
            width: 10,
            height: 10,
            alt: sameText('Room'),
            sortOrder: 0,
          },
        ],
        nearby: [
          {
            id: fixtureId('nearby', 1031),
            code: 'airport',
            kind: 'airport',
            name: sameText('Airport'),
            latitude: 24.78,
            longitude: 125.29,
            minutes: 12,
            mode: 'drive',
            sortOrder: 2,
          },
          {
            id: fixtureId('nearby', 1032),
            code: 'beach',
            kind: 'beach',
            name: sameText('Beach'),
            latitude: 24.73,
            longitude: 125.26,
            minutes: 9,
            mode: 'on_foot',
            sortOrder: 0,
          },
          {
            id: fixtureId('nearby', 1033),
            code: 'market',
            kind: 'supermarket',
            name: sameText('Market'),
            latitude: 24.8,
            longitude: 125.28,
            minutes: 4,
            mode: 'on_foot',
            sortOrder: 1,
          },
        ],
      });
    });

    it('has the property, its places, tiers top first, room types, amenities, photos and nearby places in order', async () => {
      const deps = depsFor(database().db);
      const detail = await getPropertyDetail(deps, { slug: 'miyako-stay' });
      expect(detail.region).toEqual({ code: 'miyako', name: miyako.name });
      expect(detail.area).toEqual({ code: 'miyakojima', name: miyakojima.name });
      expect(detail.tiers.map((tier) => [tier.rank, tier.kind])).toEqual([
        [0, 'double_king'],
        [1, 'deluxe'],
      ]);
      expect(detail.roomTypes.map((room) => room.tier.kind)).toEqual(['double_king', 'deluxe']);
      expect(detail.roomTypes[0]?.beds).toEqual({
        king: 2,
        queen: 0,
        double: 0,
        single: 0,
        sofa: 0,
      });
      expect(detail.roomTypes[0]?.amenities.map((amenity) => amenity.code)).toEqual([
        'kitchen',
        'wifi',
      ]);
      expect(detail.roomTypes[1]?.photos.map((photo) => photo.src)).toEqual(['/miyako/room.jpg']);
      expect(detail.amenities.map((amenity) => amenity.code)).toEqual([
        'balcony',
        'kitchen',
        'wifi',
      ]);
      expect(detail.photos.map((photo) => photo.src)).toEqual(['/miyako/a.jpg', '/miyako/b.jpg']);
      expect(detail.nearby).toEqual([
        {
          code: 'beach',
          kind: 'beach',
          name: sameText('Beach'),
          location: { latitude: 24.73, longitude: 125.26 },
          minutes: 9,
          mode: 'on_foot',
        },
        {
          code: 'market',
          kind: 'supermarket',
          name: sameText('Market'),
          location: { latitude: 24.8, longitude: 125.28 },
          minutes: 4,
          mode: 'on_foot',
        },
        {
          code: 'airport',
          kind: 'airport',
          name: sameText('Airport'),
          location: { latitude: 24.78, longitude: 125.29 },
          minutes: 12,
          mode: 'drive',
        },
      ]);
      expect(detail).toMatchObject({
        timezone: 'Asia/Tokyo',
        checkInTime: '15:00',
        checkOutTime: '11:00',
        offers: null,
        rating: null,
      });
      expect(detail.address.postalCode).toBe('904-0000');
    });

    it('adds the same live offers as search when a stay is given', async () => {
      const deps = depsFor(database().db);
      const stay = stayOf('2028-02-28', '2028-03-01');
      const detail = await getPropertyDetail(
        deps,
        { id: chatanStay.property.id },
        { stay, occupancy: two },
      );
      const hit = (await searchProperties(deps, { stay, occupancy: two })).hits.find(
        (entry) => entry.slug === 'chatan-stay',
      );
      expect(detail.offers).toEqual(hit?.offers);
      expect(detail.rating).toEqual({ average: 8.5, count: 2, includesSamples: true });
      const naha = await getPropertyDetail(
        deps,
        { slug: 'naha-stay' },
        { stay: stayOf('2028-03-03', '2028-03-04') },
      );
      expect(naha.offers).toEqual([]);
      expect(
        await codeOf(() =>
          getPropertyDetail(
            deps,
            { slug: 'naha-stay' },
            {
              stay: stayOf('2028-03-03', '2028-03-04'),
              occupancy: { adults: 1, children: 0, rooms: 2 },
            },
          ),
        ),
      ).toBe('OCCUPANCY_INVALID');
      expect(
        await codeOf(() =>
          getPropertyDetail(
            deps,
            { slug: 'naha-stay' },
            { stay: stayOf('2028-02-20', '2028-02-21') },
          ),
        ),
      ).toBe('STAY_IN_PAST');
    });

    it('throws PROPERTY_NOT_FOUND for unknown, malformed and inactive properties', async () => {
      const deps = depsFor(database().db);
      for (const key of [
        { slug: 'nowhere' },
        { id: 'not-a-uuid' },
        { id: fixtureId('property', 999) },
        { slug: 'closed-stay' },
        { slug: 'miyako\u0000stay' },
        { id: closed.property.id },
      ]) {
        expect(await codeOf(() => getPropertyDetail(deps, key))).toBe('PROPERTY_NOT_FOUND');
      }
    });
  });

  describe('ratings and reviews', () => {
    beforeAll(async () => {
      await insertPropertyContent(database().db, {
        propertyId: nahaStay.property.id,
        reviews: [
          {
            id: fixtureId('review', 1021),
            source: 'verified',
            rating: 7,
            locale: 'ja',
            body: 'old',
            authorDisplayName: 'A',
            publishedAt: new Date('2027-05-01T00:00:00Z'),
            stayedOn: d('2027-04-20'),
          },
          {
            id: fixtureId('review', 1022),
            source: 'verified',
            rating: 10,
            locale: 'en',
            body: 'new',
            authorDisplayName: 'B',
            publishedAt: new Date('2027-09-01T00:00:00Z'),
          },
          {
            id: fixtureId('review', 1023),
            source: 'verified',
            rating: 6,
            locale: 'ko',
            body: 'mid',
            authorDisplayName: 'C',
            publishedAt: new Date('2027-07-01T00:00:00Z'),
          },
        ],
      });
    });

    it('computes the rating from stored reviews', async () => {
      const deps = depsFor(database().db);
      expect(await getRatingSummary(deps, nahaStay.property.id)).toEqual({
        average: 7.7,
        count: 3,
        includesSamples: false,
      });
      expect(await getRatingSummary(deps, chatanStay.property.id)).toEqual({
        average: 8.5,
        count: 2,
        includesSamples: true,
      });
      expect(await getRatingSummary(deps, miyakoStay.property.id)).toBeNull();
      expect(await getRatingSummary(deps, 'nope')).toBeNull();
    });

    it('lists reviews newest first, or highest rated first, up to the limit', async () => {
      const deps = depsFor(database().db);
      const bodies = async (options?: Parameters<typeof listReviews>[2]) =>
        (await listReviews(deps, nahaStay.property.id, options)).map((review) => review.body);
      expect(await bodies()).toEqual(['new', 'mid', 'old']);
      expect(await bodies({ order: 'top' })).toEqual(['new', 'old', 'mid']);
      expect(await bodies({ limit: 2 })).toEqual(['new', 'mid']);
      const [oldest] = await listReviews(deps, nahaStay.property.id, {
        order: 'top',
        limit: 3,
      }).then((list) => list.slice(1));
      expect(oldest).toMatchObject({
        source: 'verified',
        rating: 7,
        locale: 'ja',
        stayedOn: '2027-04-20',
        title: null,
        bodyTranslations: null,
      });
      expect(oldest?.publishedAt).toEqual(new Date('2027-05-01T00:00:00Z'));
      for (const limit of [0, 101, 1.5]) {
        expect(await codeOf(() => listReviews(deps, nahaStay.property.id, { limit }))).toBe(
          'VALIDATION_FAILED',
        );
      }
      expect(
        await codeOf(() => listReviews(deps, nahaStay.property.id, { order: 'oldest' as never })),
      ).toBe('VALIDATION_FAILED');
    });
  });
});

describeDb('listProperties', (database) => {
  const north = { code: 'north', name: sameText('North'), sortOrder: 0 };
  const south = { code: 'south', name: sameText('South'), sortOrder: 1 };
  const a = buildPropertyFixture({
    n: 301,
    slug: 'b-first',
    region: north,
    area: { code: 'hills', name: sameText('Hills'), sortOrder: 2 },
  });
  const b = buildPropertyFixture({
    n: 302,
    slug: 'a-second',
    region: north,
    area: { code: 'hills', name: sameText('Hills'), sortOrder: 2 },
  });
  const c = buildPropertyFixture({
    n: 303,
    slug: 'z-coast',
    region: north,
    area: { code: 'coast', name: sameText('Coast'), sortOrder: 1 },
  });
  const s = buildPropertyFixture({
    n: 304,
    slug: 'a-south',
    region: south,
    area: { code: 'bay', name: sameText('Bay'), sortOrder: 0 },
  });
  const hidden = buildPropertyFixture({
    n: 305,
    slug: 'a-hidden',
    region: north,
    area: { code: 'coast', name: sameText('Coast'), sortOrder: 1 },
  });

  beforeAll(async () => {
    const { db } = database();
    for (const fixture of [a, b, c, s, hidden]) await insertPropertyFixture(db, fixture);
    await db.orm.public.Property.where({ id: hidden.property.id }).updateFirst({ active: false });
    const review = (n: number, rating: number, source: 'sample' | 'verified') => ({
      id: fixtureId('review', n),
      source,
      rating,
      locale: 'en' as const,
      body: `review ${n}`,
      authorDisplayName: 'Guest',
      publishedAt: new Date('2027-01-01T00:00:00Z'),
    });
    await insertPropertyContent(db, {
      propertyId: a.property.id,
      reviews: [review(3011, 10, 'sample')],
      photos: [
        {
          id: fixtureId('photo', 3011),
          roomTypeId: a.roomTypes[0]?.id,
          src: '/a/room.jpg',
          width: 1,
          height: 1,
          alt: sameText('room'),
          sortOrder: 0,
        },
        {
          id: fixtureId('photo', 3012),
          src: '/a/late.jpg',
          width: 1,
          height: 1,
          alt: sameText('late'),
          sortOrder: 7,
        },
        {
          id: fixtureId('photo', 3013),
          src: '/a/cover.jpg',
          width: 2,
          height: 3,
          alt: sameText('cover'),
          sortOrder: 4,
        },
      ],
    });
    await insertPropertyContent(db, {
      propertyId: b.property.id,
      reviews: [
        review(3021, 6, 'verified'),
        review(3022, 6, 'verified'),
        review(3023, 6, 'verified'),
      ],
    });
    await insertPropertyContent(db, {
      propertyId: hidden.property.id,
      reviews: [review(3051, 1, 'verified')],
    });
  });

  it('lists active properties by region and area sort order, then slug, with names and locations', async () => {
    const deps = depsFor(database().db);
    const list = await listProperties(deps);
    expect(list.properties.map((property) => property.slug)).toEqual([
      'z-coast',
      'a-second',
      'b-first',
      'a-south',
    ]);
    expect(list.properties[0]).toMatchObject({
      id: c.property.id,
      region: { code: 'north', name: sameText('North') },
      area: { code: 'coast', name: sameText('Coast') },
      location: { latitude: 26.31, longitude: 127.76 },
      name: c.property.name,
      tagline: c.property.tagline,
    });
  });

  it('filters by region, or by an area of a region', async () => {
    const deps = depsFor(database().db);
    expect((await listProperties(deps, { region: 'south' })).properties.map((p) => p.slug)).toEqual(
      ['a-south'],
    );
    expect(
      (await listProperties(deps, { region: 'north', area: 'hills' })).properties.map(
        (p) => p.slug,
      ),
    ).toEqual(['a-second', 'b-first']);
    expect((await listProperties(deps, { region: 'south', area: 'hills' })).properties).toEqual([]);
    expect(await listProperties(deps, { area: 'hills' }).catch((e: unknown) => e)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'area', code: 'VALIDATION_FAILED' }] },
    });
    expect(
      await listProperties(deps, { region: 'no\u0000rth' }).catch((e: unknown) => e),
    ).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: 'region', code: 'VALIDATION_FAILED' }] },
    });
    expect(
      (await listProperties(deps, { region: 'north', area: 'coast' })).properties.map(
        (p) => p.slug,
      ),
    ).toEqual(['z-coast']);
    expect(await listProperties(deps, { region: 'nowhere' })).toEqual({
      properties: [],
      rating: null,
    });
  });

  it('takes the cover from the property photos (never a room photo) with the lowest sortOrder', async () => {
    const list = await listProperties(depsFor(database().db));
    expect(list.properties.find((p) => p.slug === 'b-first')?.photo).toEqual({
      src: '/a/cover.jpg',
      width: 2,
      height: 3,
      alt: sameText('cover'),
    });
    expect(list.properties.find((p) => p.slug === 'a-second')?.photo).toBeNull();
  });

  it('rates each property and all of them together as the mean of every listed review', async () => {
    const deps = depsFor(database().db);
    const list = await listProperties(deps);
    expect(list.properties.map((p) => [p.slug, p.rating])).toEqual([
      ['z-coast', null],
      ['a-second', { average: 6, count: 3, includesSamples: false }],
      ['b-first', { average: 10, count: 1, includesSamples: true }],
      ['a-south', null],
    ]);
    // (10 + 6 + 6 + 6) / 4 = 7, not the mean of the two means (8); the inactive property's review is not counted.
    expect(list.rating).toEqual({ average: 7, count: 4, includesSamples: true });
    expect((await listProperties(deps, { region: 'north', area: 'hills' })).rating).toEqual({
      average: 7,
      count: 4,
      includesSamples: true,
    });
    expect((await listProperties(deps, { region: 'north', area: 'coast' })).rating).toBeNull();
  });

  it('says includesSamples only when a counted review is a sample', async () => {
    const { db } = database();
    const only = buildPropertyFixture({
      n: 306,
      slug: 'only-verified',
      region: south,
      area: { code: 'cape', name: sameText('Cape'), sortOrder: 5 },
    });
    await insertPropertyFixture(db, only);
    await insertPropertyContent(db, {
      propertyId: only.property.id,
      reviews: [7, 8].map((rating, index) => ({
        id: fixtureId('review', 3061 + index),
        source: 'verified' as const,
        rating,
        locale: 'ja' as const,
        body: 'x',
        authorDisplayName: 'G',
        publishedAt: new Date('2027-02-01T00:00:00Z'),
      })),
    });
    expect((await listProperties(depsFor(db), { region: 'south', area: 'cape' })).rating).toEqual({
      average: 7.5,
      count: 2,
      includesSamples: false,
    });
  });
});

describeDb('getPropertyCalendar', (database) => {
  const fixture = buildPropertyFixture({ n: 401, slug: 'calendar-stay' });
  const doubleKing = fixture.roomTypes[0];
  const twin = fixture.roomTypes[1];

  beforeAll(async () => {
    const { db } = database();
    if (!doubleKing || !twin) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, [
      { roomTypeId: doubleKing.id, from: d('2027-01-01'), to: d('2028-07-01'), total: 1 },
      { roomTypeId: twin.id, from: d('2027-01-01'), to: d('2028-07-01'), total: 2 },
    ]);
    const nonrefTwin = fixture.ratePlans.find(
      (plan) => plan.roomTypeId === twin.id && !plan.refundable,
    );
    await insertPropertyContent(db, {
      propertyId: fixture.property.id,
      rateDays: [
        { ratePlanId: nonrefTwin?.id ?? '', date: d('2028-02-28'), nightlyRateYen: 10_000 },
      ],
    });
    // 1 March: every room booked. 2 March: both room types stopped. 4 March: only the Double King booked.
    await book(db, 4011, fixture, doubleKing.id, stayOf('2028-03-01', '2028-03-02'), 1);
    await book(db, 4012, fixture, twin.id, stayOf('2028-03-01', '2028-03-02'), 2);
    await db.orm.public.InventoryDay.where({ date: '2028-03-02' }).updateAndCount({
      stopSell: true,
    });
    await book(db, 4013, fixture, doubleKing.id, stayOf('2028-03-04', '2028-03-05'), 1);
  });

  const query = (from: string, to: string, occupancy = two) => ({
    propertyId: fixture.property.id,
    from: d(from),
    to: d(to),
    occupancy,
  });
  const byDate = (nights: Awaited<ReturnType<typeof getPropertyCalendar>>) =>
    new Map(nights.map((entry) => [entry.date as string, entry]));

  it('has one entry per night, 29 February 2028 included and 28 nights in February 2027', async () => {
    const deps = depsFor(database().db, '2026-12-29T03:00:00.000Z');
    const february2028 = await getPropertyCalendar(deps, query('2028-02-01', '2028-03-01'));
    expect(february2028).toHaveLength(29);
    expect(february2028.at(-1)?.date).toBe('2028-02-29');
    expect(february2028.map((entry) => entry.date)).toEqual(
      eachNight(stayOf('2028-02-01', '2028-03-01')),
    );
    const february2027 = await getPropertyCalendar(deps, query('2027-02-01', '2027-03-01'));
    expect(february2027).toHaveLength(28);
    expect(february2027.at(-1)?.date).toBe('2027-02-28');
    expect(february2027.every((entry) => entry.roomTypeIds.length === 2)).toBe(true);
  });

  it('prices one room for one night with its consumption tax, before fees; a RateDay override sets it', async () => {
    const nights = byDate(
      await getPropertyCalendar(depsFor(database().db), query('2028-02-25', '2028-03-06')),
    );
    // The cheapest plan is the non-refundable twin: 26,000 x 90% = 23,400 + 2,340 tax.
    expect(nights.get('2028-02-29')).toEqual({
      date: '2028-02-29',
      roomTypeIds: [doubleKing?.id, twin?.id],
      fromNightlyYen: 25_740,
    });
    expect(nights.get('2028-02-28')?.fromNightlyYen).toBe(11_000);
    expect(nights.get('2028-03-04')).toEqual({
      date: '2028-03-04',
      roomTypeIds: [twin?.id],
      fromNightlyYen: 25_740,
    });
    const doubleKingOnly = byDate(
      await getPropertyCalendar(
        depsFor(database().db),
        query('2028-02-29', '2028-03-01', { adults: 3, children: 1, rooms: 1 }),
      ),
    );
    // Non-refundable Double King: 30,000 x 90% = 27,000 + 2,700 tax.
    expect(doubleKingOnly.get('2028-02-29')).toEqual({
      date: '2028-02-29',
      roomTypeIds: [doubleKing?.id],
      fromNightlyYen: 29_700,
    });
  });

  it('closes fully booked and stopped nights', async () => {
    const nights = byDate(
      await getPropertyCalendar(depsFor(database().db), query('2028-02-29', '2028-03-04')),
    );
    expect(nights.get('2028-03-01')).toEqual({
      date: '2028-03-01',
      roomTypeIds: [],
      fromNightlyYen: null,
    });
    expect(nights.get('2028-03-02')).toEqual({
      date: '2028-03-02',
      roomTypeIds: [],
      fromNightlyYen: null,
    });
    expect(nights.get('2028-03-03')?.roomTypeIds).toHaveLength(2);
  });

  it('needs occupancy.rooms rooms free in a room type that fits', async () => {
    const nights = byDate(
      await getPropertyCalendar(
        depsFor(database().db),
        query('2028-02-29', '2028-03-01', { adults: 2, children: 0, rooms: 2 }),
      ),
    );
    expect(nights.get('2028-02-29')?.roomTypeIds).toEqual([twin?.id]);
    const crowd = byDate(
      await getPropertyCalendar(
        depsFor(database().db),
        query('2028-02-29', '2028-03-01', { adults: 5, children: 0, rooms: 1 }),
      ),
    );
    expect(crowd.get('2028-02-29')).toEqual({
      date: '2028-02-29',
      roomTypeIds: [],
      fromNightlyYen: null,
    });
  });

  it('frees a night the moment its hold expires, before any sweep', async () => {
    const { db } = database();
    if (!doubleKing || !twin) throw new Error('fixture shape');
    const expiresAt = new Date(Date.parse(FIXED_NOW) + 15 * 60_000);
    const first = await holdRooms(db, fixture, doubleKing.id, [d('2028-03-03')], 1, expiresAt);
    const second = await holdRooms(db, fixture, twin.id, [d('2028-03-03')], 2, expiresAt);
    const deps = depsFor(db);
    expect(
      byDate(await getPropertyCalendar(deps, query('2028-03-03', '2028-03-04'))).get('2028-03-03')
        ?.roomTypeIds,
    ).toEqual([]);
    await expireHoldNow(db, first, new Date(FIXED_NOW));
    await expireHoldNow(db, second, new Date(FIXED_NOW));
    expect(
      byDate(await getPropertyCalendar(deps, query('2028-03-03', '2028-03-04'))).get('2028-03-03')
        ?.roomTypeIds,
    ).toEqual([doubleKing.id, twin.id]);
  });

  it('leaves nights before today (Asia/Tokyo) and past the booking horizon empty', async () => {
    const { db } = database();
    // 2028-02-24 23:30 JST is still the 24th in Tokyo.
    const nights = await getPropertyCalendar(
      depsFor(db, '2028-02-24T14:30:00.000Z', { bookingHorizonDays: 3 }),
      query('2028-02-22', '2028-03-01'),
    );
    expect(nights.map((entry) => [entry.date, entry.roomTypeIds.length])).toEqual([
      ['2028-02-22', 0],
      ['2028-02-23', 0],
      ['2028-02-24', 2],
      ['2028-02-25', 2],
      ['2028-02-26', 2],
      ['2028-02-27', 2],
      ['2028-02-28', 0],
      ['2028-02-29', 0],
    ]);
    expect(
      nights
        .filter((entry) => entry.roomTypeIds.length === 0)
        .every((entry) => entry.fromNightlyYen === null),
    ).toBe(true);
    // 15:30 UTC on the 24th is already 00:30 on the 25th in Tokyo: the 24th is in the past.
    const tokyoTomorrow = await getPropertyCalendar(
      depsFor(db, '2028-02-24T15:30:00.000Z', { bookingHorizonDays: 3 }),
      query('2028-02-24', '2028-03-01'),
    );
    expect(tokyoTomorrow.map((entry) => [entry.date, entry.roomTypeIds.length])).toEqual([
      ['2028-02-24', 0],
      ['2028-02-25', 2],
      ['2028-02-26', 2],
      ['2028-02-27', 2],
      ['2028-02-28', 2],
      ['2028-02-29', 0],
    ]);
  });

  it('refuses more than 92 nights, an empty range and bad input', async () => {
    const deps = depsFor(database().db);
    expect(await getPropertyCalendar(deps, query('2028-03-01', '2028-06-01'))).toHaveLength(92);
    for (const [from, to] of [
      ['2028-03-01', '2028-06-02'],
      ['2028-03-01', '2028-03-01'],
      ['2028-03-02', '2028-03-01'],
    ]) {
      const error = await getPropertyCalendar(deps, query(from as string, to as string)).catch(
        (e: unknown) => e,
      );
      expect(error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: 'to', code: 'VALIDATION_FAILED' }] },
      });
    }
    expect(await codeOf(() => getPropertyCalendar(deps, query('2027-02-29', '2027-03-05')))).toBe(
      'DATE_INVALID',
    );
    expect(
      await codeOf(() =>
        getPropertyCalendar(deps, {
          ...query('2028-03-01', '2028-03-05'),
          propertyId: fixtureId('property', 998),
        }),
      ),
    ).toBe('PROPERTY_NOT_FOUND');
    expect(
      await codeOf(() =>
        getPropertyCalendar(
          deps,
          query('2028-03-01', '2028-03-05', { adults: 2, children: 0, rooms: 0 }),
        ),
      ),
    ).toBe('OCCUPANCY_INVALID');
    expect(
      await codeOf(() =>
        getPropertyCalendar(
          deps,
          query('2028-03-01', '2028-03-05', { adults: 1, children: 0, rooms: 2 }),
        ),
      ),
    ).toBe('OCCUPANCY_INVALID');
  });
});

describeDb('inactive room types and rate plans', (database) => {
  // Double King: both plans retired. Deluxe: the room type retired. Standard: only its flexible plan sells.
  const fixture = buildPropertyFixture({
    n: 105,
    slug: 'retired-stay',
    lowerTiers: [{ code: 'deluxe', kind: 'deluxe' }, 'standard'],
  });
  const doubleKing = roomOf(fixture, 'double_king');
  const deluxe = roomOf(fixture, 'deluxe');
  const standard = roomOf(fixture, 'standard');
  const stay = stayOf('2028-03-10', '2028-03-12');

  beforeAll(async () => {
    const { db } = database();
    const orm = db.orm.public;
    await insertPropertyFixture(db, fixture);
    await insertInventory(
      db,
      fixture.roomTypes.map((room) => ({
        roomTypeId: room.id,
        from: d('2028-03-01'),
        to: d('2028-04-01'),
        total: 3,
      })),
    );
    await orm.RoomType.where({ id: deluxe.id }).updateFirst({ active: false });
    await orm.RatePlan.where({ roomTypeId: doubleKing.id }).updateAndCount({ active: false });
    await orm.RatePlan.where({ roomTypeId: standard.id, refundable: false }).updateAndCount({
      active: false,
    });
  });

  const offered = (offers: ReadonlyArray<{ code: string; ratePlans: Array<{ code: string }> }>) =>
    offers.map((offer) => [offer.code, offer.ratePlans.map((plan) => plan.code)]);

  it('search offers only active room types, each with its active plans', async () => {
    const { hits } = await searchProperties(depsFor(database().db), { stay, occupancy: two });
    expect(hits.map((hit) => [hit.slug, offered(hit.offers)])).toEqual([
      ['retired-stay', [['standard_room', ['flex']]]],
    ]);
  });

  it('a property page lists only active room types and offers their active plans', async () => {
    const deps = depsFor(database().db);
    const detail = await getPropertyDetail(
      deps,
      { slug: 'retired-stay' },
      { stay, occupancy: two },
    );
    expect(detail.roomTypes.map((room) => room.code)).toEqual([
      'double_king_room',
      'standard_room',
    ]);
    expect(offered(detail.offers ?? [])).toEqual([['standard_room', ['flex']]]);
  });

  it('the calendar opens and prices only active room types with an active plan', async () => {
    const nights = await getPropertyCalendar(depsFor(database().db), {
      propertyId: fixture.property.id,
      from: d('2028-03-10'),
      to: d('2028-03-11'),
      occupancy: two,
    });
    // The standard flexible plan: 22,000 + 2,200 tax. Its cheaper non-refundable plan is retired.
    expect(nights).toEqual([
      { date: '2028-03-10', roomTypeIds: [standard.id], fromNightlyYen: 24_200 },
    ]);
  });
});
