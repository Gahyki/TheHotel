import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createHotelDeps, type HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, PolicySnapshot, Stay } from '../core/types.ts';
import { addDays, eachNight, localToInstant } from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { quoteInputFrom } from '../pricing/load.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { insertBookingFixture } from '../testing/bookings.ts';
import { createTestClock, FIXED_NOW } from '../testing/clock.ts';
import { insertAmenities, insertPropertyContent } from '../testing/content.ts';
import {
  buildPropertyFixture,
  FIXTURE_CURRENCY,
  FIXTURE_TIME_ZONE,
  insertInventory,
  insertPropertyFixture,
  type PropertyFixture,
  sameText,
} from '../testing/fixtures.ts';
import { expireHoldNow } from '../testing/holds.ts';
import { fixtureId } from '../testing/ids.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { describeDb } from '../testing/vitest.ts';
import { getPropertyCalendar } from './calendar.ts';
import { listProperties } from './list.ts';
import { getPropertyDetail, getRatingSummary, listReviews } from './property.ts';
import { searchProperties } from './search.ts';

// A spy over the real quote input, so one test can make a plan unpriced (the schema always has a rate).
vi.mock('../pricing/load.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pricing/load.ts')>();
  return { ...real, quoteInputFrom: vi.fn(real.quoteInputFrom) };
});

const d = (value: string) => value as IsoDate;
const stayOf = (checkIn: string, checkOut: string): Stay => ({
  checkIn: d(checkIn),
  checkOut: d(checkOut),
});
const two = { adults: 2, children: 0, rooms: 1 };

const westCoast = {
  code: 'west-coast',
  name: { en: 'West Coast', ja: '西海岸', 'zh-CN': '西海岸', 'zh-TW': '西海岸', ko: '서해안' },
  sortOrder: 0,
};
const eastIsles = { code: 'east-isles', name: sameText('East Isles'), sortOrder: 1 };
const harbor = {
  code: 'harbor',
  name: { en: 'Harbor', ja: '港', 'zh-CN': '港湾', 'zh-TW': '港灣', ko: '항구' },
  sortOrder: 1,
};
const oldTown = { code: 'old-town', name: sameText('Old Town'), sortOrder: 0 };
const eastIsle = { code: 'east-isle', name: sameText('East Isle'), sortOrder: 0 };

function depsFor(
  db: HotelDb,
  now: string = FIXED_NOW,
  settings: Partial<HotelDeps['settings']> = {},
): HotelDeps {
  return createHotelDeps({
    db,
    clock: createTestClock(now),
    settings: { ...TEST_SETTINGS, ...settings },
  });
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
  const roomSubtotal = ratePlan.nightlyRate * nights * rooms;
  const taxAmount = Math.floor(roomSubtotal / 10);
  const quote: PriceQuote = {
    version: 1,
    currency: FIXTURE_CURRENCY,
    nights,
    rooms,
    lines: [],
    roomSubtotal,
    feeTotal: 0,
    taxableAmount: roomSubtotal,
    taxAmount,
    total: roomSubtotal + taxAmount,
    taxName: { en: 'Tax' },
    taxBasisPoints: 1000,
    taxIncluded: false,
    taxRounding: 'floor',
  };
  const snapshot: PolicySnapshot = {
    version: 1,
    refundable: true,
    policyCode: fixture.policy.code,
    rules: fixture.policy.rules,
    timezone: FIXTURE_TIME_ZONE,
    checkIn: stay.checkIn,
    checkInTime: '15:00',
    checkInAt: localToInstant(stay.checkIn, '15:00', FIXTURE_TIME_ZONE).toISOString(),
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
    quotedTotal: 1,
    quotedCurrency: fixture.property.currency,
    policySnapshot: {},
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

describeDb('searchProperties', (database) => {
  // Each property names its own ladder (class in brackets). Harbor: Penthouse (suite) > suite >
  // deluxe > standard. Old Town: Loft (deluxe) > standard, one room each. Isle: Villa (suite) >
  // deluxe. Areas sort Old Town before Harbor; regions West Coast before East Isles.
  const harborStay = buildPropertyFixture({
    n: 101,
    slug: 'harbor-stay',
    region: westCoast,
    area: harbor,
    tiers: [
      { code: 'penthouse', kind: 'suite', name: sameText('Penthouse') },
      { code: 'suite', kind: 'suite' },
      { code: 'deluxe', kind: 'deluxe' },
      { code: 'standard', kind: 'standard' },
    ],
  });
  const oldTownStay = buildPropertyFixture({
    n: 102,
    slug: 'old-town-stay',
    region: westCoast,
    area: oldTown,
    tiers: [{ code: 'loft', kind: 'deluxe', name: sameText('Loft') }, 'standard'],
  });
  const isleStay = buildPropertyFixture({
    n: 103,
    slug: 'isle-stay',
    region: eastIsles,
    area: eastIsle,
    tiers: [
      { code: 'villa', kind: 'suite', name: sameText('Villa') },
      { code: 'deluxe', kind: 'deluxe' },
    ],
    roomTypes: { villa: { kingBeds: 1, queenBeds: 2, doubleBeds: 3, singleBeds: 4, sofaBeds: 5 } },
  });
  const tierOf = (fixture: PropertyFixture, code: string) => {
    const tier = fixture.tiers.find((entry) => entry.code === code);
    if (!tier) throw new Error(`no tier ${code}`);
    return tier.id;
  };
  const closed = buildPropertyFixture({
    n: 104,
    slug: 'closed-stay',
    region: westCoast,
    area: harbor,
  });
  const from = d('2026-12-29');
  const to = d('2028-04-01');

  beforeAll(async () => {
    const { db } = database();
    for (const fixture of [harborStay, oldTownStay, isleStay, closed])
      await insertPropertyFixture(db, fixture);
    await db.orm.public.Property.where({ id: closed.property.id }).updateFirst({ active: false });
    const totals: Array<[PropertyFixture, number[]]> = [
      [harborStay, [2, 5, 5, 5]],
      [oldTownStay, [1, 1]],
      [isleStay, [3, 3]],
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
    // Old Town is fully booked on 3 and 4 March 2028.
    for (const [index, room] of oldTownStay.roomTypes.entries()) {
      await book(db, 1020 + index, oldTownStay, room.id, stayOf('2028-03-03', '2028-03-05'), 1);
    }
    await insertPropertyContent(db, {
      propertyId: harborStay.property.id,
      photos: [
        {
          id: fixtureId('photo', 1011),
          roomTypeId: roomOf(harborStay, 'penthouse').id,
          src: '/rooms/dk.jpg',
          width: 800,
          height: 600,
          alt: sameText('Room'),
          sortOrder: -5,
        },
        {
          id: fixtureId('photo', 1012),
          src: '/harbor/second.jpg',
          width: 800,
          height: 600,
          alt: sameText('Second'),
          sortOrder: 3,
        },
        {
          id: fixtureId('photo', 1013),
          src: '/harbor/cover.jpg',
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
    expect(result.hits.map((hit) => hit.slug)).toEqual([
      'old-town-stay',
      'harbor-stay',
      'isle-stay',
    ]);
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

  it("keeps the minimum tier or better: its own property's ladder, other properties' classes", async () => {
    const deps = depsFor(database().db);
    const stay = stayOf('2028-03-10', '2028-03-12');
    const codes = async (minTier: string) =>
      Object.fromEntries(
        (await searchProperties(deps, { stay, occupancy: two, minTier })).hits.map((hit) => [
          hit.slug,
          hit.offers.map((offer) => offer.tier.code),
        ]),
      );
    // Harbor's second tier: Harbor's top two; Isle's suite-class Villa; nothing of Old Town.
    expect(await codes(tierOf(harborStay, 'suite'))).toEqual({
      'harbor-stay': ['penthouse', 'suite'],
      'isle-stay': ['villa'],
    });
    // Harbor's top: only the Penthouse there, though the suite tier below shares its class.
    expect(await codes(tierOf(harborStay, 'penthouse'))).toEqual({
      'harbor-stay': ['penthouse'],
      'isle-stay': ['villa'],
    });
    // Isle's deluxe tier, its lowest: all of Isle, deluxe or better elsewhere.
    expect(await codes(tierOf(isleStay, 'deluxe'))).toEqual({
      'old-town-stay': ['loft'],
      'harbor-stay': ['penthouse', 'suite', 'deluxe'],
      'isle-stay': ['villa', 'deluxe'],
    });
    // Old Town's top is a deluxe-class tier: no suite elsewhere is left out for it.
    expect(await codes(tierOf(oldTownStay, 'loft'))).toEqual({
      'old-town-stay': ['loft'],
      'harbor-stay': ['penthouse', 'suite', 'deluxe'],
      'isle-stay': ['villa', 'deluxe'],
    });
    const all = await searchProperties(deps, { stay, occupancy: two });
    const harborHit = all.hits.find((hit) => hit.slug === 'harbor-stay');
    expect(harborHit?.offers.map((offer) => [offer.tier.rank, offer.tier.kind])).toEqual([
      [0, 'suite'],
      [1, 'suite'],
      [2, 'deluxe'],
      [3, 'standard'],
    ]);
    expect(harborHit?.offers[0]?.tier.name).toEqual(sameText('Penthouse'));
    for (const minTier of [
      'suite',
      fixtureId('tier', 999_999),
      `${tierOf(harborStay, 'suite')} `,
    ]) {
      expect(
        await codeOf(() => searchProperties(deps, { stay, occupancy: two, minTier })),
        minTier,
      ).toBe('VALIDATION_FAILED');
    }
  });

  it('leaves out fully booked properties and room types without rooms on every night', async () => {
    const deps = depsFor(database().db);
    for (const stay of [
      stayOf('2028-03-03', '2028-03-05'),
      stayOf('2028-03-04', '2028-03-06'),
      stayOf('2028-03-02', '2028-03-04'),
    ]) {
      const result = await searchProperties(deps, { stay, occupancy: two });
      expect(result.hits.map((hit) => hit.slug)).toEqual(['harbor-stay', 'isle-stay']);
    }
    const after = await searchProperties(deps, {
      stay: stayOf('2028-03-05', '2028-03-06'),
      occupancy: two,
    });
    expect(after.hits.map((hit) => hit.slug)).toContain('old-town-stay');
    const beyondInventory = await searchProperties(deps, {
      stay: stayOf('2028-03-31', '2028-04-02'),
      occupancy: two,
    });
    expect(beyondInventory.hits).toEqual([]);
  });

  it('labels a room scarce only once some of its rooms are taken and few are left', async () => {
    const { db } = database();
    const deps = depsFor(db);
    const strict = depsFor(db, FIXED_NOW, { scarcityThreshold: 1 });
    const stay = stayOf('2028-03-15', '2028-03-17');
    const later = new Date(Date.parse(FIXED_NOW) + 15 * 60_000);
    const offerOf = async (slug: string, tier: string, on = deps) =>
      (await searchProperties(on, { stay, occupancy: two })).hits
        .find((hit) => hit.slug === slug)
        ?.offers.find((offer) => offer.tier.code === tier);
    // Nothing taken: two of two, or a property's only room, is no scarcity.
    expect(await offerOf('harbor-stay', 'penthouse')).toMatchObject({
      availableRooms: 2,
      scarce: false,
    });
    expect(await offerOf('old-town-stay', 'loft')).toMatchObject({
      availableRooms: 1,
      scarce: false,
    });
    // Nor is a night put on sale with fewer rooms.
    const villa = roomOf(isleStay, 'villa').id;
    const setVilla = (total: number) =>
      db.orm.public.InventoryDay.where({ roomTypeId: villa, date: '2028-03-16' }).updateFirst({
        total,
      });
    await setVilla(1);
    expect(await offerOf('isle-stay', 'villa')).toMatchObject({
      availableRooms: 1,
      scarce: false,
    });
    await setVilla(3);

    const suite = roomOf(harborStay, 'suite').id;
    expect(await offerOf('harbor-stay', 'suite')).toMatchObject({
      availableRooms: 5,
      scarce: false,
    });
    const suiteHold = await holdRooms(db, harborStay, suite, [d('2028-03-16')], 3, later);
    expect(await offerOf('harbor-stay', 'suite')).toMatchObject({
      availableRooms: 2,
      scarce: true,
    });
    expect(await offerOf('harbor-stay', 'suite', strict)).toMatchObject({
      availableRooms: 2,
      scarce: false,
    });
    const penthouse = roomOf(harborStay, 'penthouse').id;
    const penthouseHold = await holdRooms(db, harborStay, penthouse, [d('2028-03-15')], 1, later);
    expect(await offerOf('harbor-stay', 'penthouse', strict)).toMatchObject({
      availableRooms: 1,
      scarce: true,
    });
    for (const holdId of [suiteHold, penthouseHold]) {
      await expireHoldNow(db, holdId, new Date(FIXED_NOW));
    }
    expect(await offerOf('harbor-stay', 'suite')).toMatchObject({
      availableRooms: 5,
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
    expect(fourInOne.hits.flatMap((hit) => hit.offers.map((offer) => offer.tier.code))).toEqual([
      'loft',
      'penthouse',
      'villa',
    ]);
    const twoRooms = await searchProperties(deps, {
      stay,
      occupancy: { adults: 4, children: 1, rooms: 2 },
    });
    expect(
      twoRooms.hits.map((hit) => [hit.slug, hit.offers.map((offer) => offer.tier.code)]),
    ).toEqual([
      ['harbor-stay', ['penthouse']],
      ['isle-stay', ['villa']],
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
    const inEastIsles = await searchProperties(deps, {
      region: 'east-isles',
      stay,
      occupancy: two,
    });
    expect(inEastIsles.hits.map((hit) => hit.slug)).toEqual(['isle-stay']);
    const inOldTown = await searchProperties(deps, {
      region: 'west-coast',
      area: 'old-town',
      stay,
      occupancy: two,
    });
    expect(inOldTown.hits.map((hit) => hit.slug)).toEqual(['old-town-stay']);
    const hit = (
      await searchProperties(deps, { region: 'west-coast', area: 'harbor', stay, occupancy: two })
    ).hits[0];
    expect(hit?.region).toEqual({ code: 'west-coast', name: westCoast.name });
    expect(hit?.area).toEqual({ code: 'harbor', name: harbor.name });
    expect(hit?.slug).toBe('harbor-stay');
    expect(
      await searchProperties(deps, { region: 'east-isles', area: 'harbor', stay, occupancy: two }),
    ).toMatchObject({ hits: [] });
    const areaAlone = await searchProperties(deps, { area: 'harbor', stay, occupancy: two }).catch(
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
      const totals = hit.offers.flatMap((offer) => offer.ratePlans.map((plan) => plan.quote.total));
      expect(hit.fromTotal).toBe(Math.min(...totals));
      for (const offer of hit.offers) {
        const sorted = [...offer.ratePlans].sort((a, b) => a.quote.total - b.quote.total);
        expect(offer.ratePlans.map((plan) => plan.code)).toEqual(sorted.map((plan) => plan.code));
      }
    }
    const harborHit = result.hits.find((hit) => hit.slug === 'harbor-stay');
    expect(harborHit?.photo).toEqual({
      src: '/harbor/cover.jpg',
      width: 1600,
      height: 900,
      alt: sameText('Cover'),
    });
    expect(harborHit?.rating).toEqual({ average: 8.5, count: 2, includesSamples: true });
    expect(result.hits.find((hit) => hit.slug === 'old-town-stay')).toMatchObject({
      photo: null,
      rating: null,
    });
    const policy = harborHit?.offers[0]?.ratePlans.find((plan) => plan.refundable)?.policy;
    expect(policy).toMatchObject({ refundable: true, policyCode: 'flex48', checkInTime: '15:00' });
    const nonref = harborHit?.offers[0]?.ratePlans.find((plan) => !plan.refundable)?.policy;
    expect(nonref).toMatchObject({ refundable: false, policyCode: null, rules: [] });
  });

  it('drops a rate plan whose nights have no rate, and a room type left with none', async () => {
    const deps = depsFor(database().db);
    const flexSuite = harborStay.ratePlans.find(
      (plan) => plan.roomTypeId === roomOf(harborStay, 'suite').id && plan.refundable,
    );
    const suiteIds = harborStay.ratePlans
      .filter((plan) => plan.roomTypeId === roomOf(harborStay, 'suite').id)
      .map((plan) => plan.id);
    const { quoteInputFrom: defaultInput } =
      await vi.importActual<typeof import('../pricing/load.ts')>('../pricing/load.ts');
    const unpriced = (planIds: readonly (string | undefined)[]) =>
      vi.mocked(quoteInputFrom).mockImplementation((request, plan, property) => {
        if (planIds.includes((plan as { id?: string }).id))
          throw new HotelError('RATE_NOT_AVAILABLE');
        return defaultInput(request, plan, property);
      });
    unpriced([flexSuite?.id]);
    try {
      const harborHit = (
        await searchProperties(deps, { stay: stayOf('2028-03-10', '2028-03-11'), occupancy: two })
      ).hits.find((hit) => hit.slug === 'harbor-stay');
      expect(
        harborHit?.offers
          .find((offer) => offer.tier.code === 'suite')
          ?.ratePlans.map((plan) => plan.code),
      ).toEqual(['nonref']);
      unpriced(suiteIds);
      const without = (
        await searchProperties(deps, { stay: stayOf('2028-03-10', '2028-03-11'), occupancy: two })
      ).hits.find((hit) => hit.slug === 'harbor-stay');
      expect(without?.offers.map((offer) => offer.tier.code)).toEqual([
        'penthouse',
        'deluxe',
        'standard',
      ]);
      vi.mocked(quoteInputFrom).mockImplementation(() => {
        throw new HotelError('RATE_PLAN_NOT_FOUND');
      });
      expect(
        await codeOf(() =>
          searchProperties(deps, { stay: stayOf('2028-03-10', '2028-03-11'), occupancy: two }),
        ),
      ).toBe('RATE_PLAN_NOT_FOUND');
    } finally {
      vi.mocked(quoteInputFrom).mockImplementation(defaultInput);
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
        propertyId: isleStay.property.id,
        amenityCodes: ['wifi', 'kitchen', 'balcony'],
        roomTypeAmenityCodes: { [roomOf(isleStay, 'villa').id]: ['wifi', 'kitchen'] },
        photos: [
          {
            id: fixtureId('photo', 1031),
            src: '/isle/b.jpg',
            width: 10,
            height: 10,
            alt: sameText('B'),
            sortOrder: 2,
          },
          {
            id: fixtureId('photo', 1032),
            src: '/isle/a.jpg',
            width: 10,
            height: 10,
            alt: sameText('A'),
            sortOrder: 1,
          },
          {
            id: fixtureId('photo', 1033),
            roomTypeId: roomOf(isleStay, 'deluxe').id,
            src: '/isle/room.jpg',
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
            latitude: 10.78,
            longitude: 20.29,
            minutes: 12,
            mode: 'drive',
            sortOrder: 2,
          },
          {
            id: fixtureId('nearby', 1032),
            code: 'beach',
            kind: 'beach',
            name: sameText('Beach'),
            latitude: 10.73,
            longitude: 20.26,
            minutes: 9,
            mode: 'on_foot',
            sortOrder: 0,
          },
          {
            id: fixtureId('nearby', 1033),
            code: 'market',
            kind: 'supermarket',
            name: sameText('Market'),
            latitude: 10.8,
            longitude: 20.28,
            minutes: 4,
            mode: 'on_foot',
            sortOrder: 1,
          },
        ],
      });
    });

    it('has the property, its places, tiers top first, room types, amenities, photos and nearby places in order', async () => {
      const deps = depsFor(database().db);
      const detail = await getPropertyDetail(deps, { slug: 'isle-stay' });
      expect(detail.region).toEqual({ code: 'east-isles', name: eastIsles.name });
      expect(detail.area).toEqual({ code: 'east-isle', name: eastIsle.name });
      expect(detail.tiers.map((tier) => [tier.rank, tier.kind, tier.name.en])).toEqual([
        [0, 'suite', 'Villa'],
        [1, 'deluxe', 'deluxe'],
      ]);
      expect(detail.roomTypes.map((room) => room.tier.code)).toEqual(['villa', 'deluxe']);
      expect(detail.roomTypes[0]?.beds).toEqual({
        king: 1,
        queen: 2,
        double: 3,
        single: 4,
        sofa: 5,
      });
      expect(detail.roomTypes[0]?.amenities.map((amenity) => amenity.code)).toEqual([
        'kitchen',
        'wifi',
      ]);
      expect(detail.roomTypes[1]?.photos.map((photo) => photo.src)).toEqual(['/isle/room.jpg']);
      expect(detail.amenities.map((amenity) => amenity.code)).toEqual([
        'balcony',
        'kitchen',
        'wifi',
      ]);
      expect(detail.photos.map((photo) => photo.src)).toEqual(['/isle/a.jpg', '/isle/b.jpg']);
      expect(detail.nearby).toEqual([
        {
          code: 'beach',
          kind: 'beach',
          name: sameText('Beach'),
          location: { latitude: 10.73, longitude: 20.26 },
          minutes: 9,
          mode: 'on_foot',
        },
        {
          code: 'market',
          kind: 'supermarket',
          name: sameText('Market'),
          location: { latitude: 10.8, longitude: 20.28 },
          minutes: 4,
          mode: 'on_foot',
        },
        {
          code: 'airport',
          kind: 'airport',
          name: sameText('Airport'),
          location: { latitude: 10.78, longitude: 20.29 },
          minutes: 12,
          mode: 'drive',
        },
      ]);
      expect(detail).toMatchObject({
        timezone: FIXTURE_TIME_ZONE,
        currency: FIXTURE_CURRENCY,
        tax: { name: { en: 'Tax' }, basisPoints: 1000, included: false },
        // The mandatory fees, so a site can show a from-price with them before a stay is chosen.
        fees: [
          {
            code: 'cleaning',
            name: sameText('Cleaning fee'),
            kind: 'per_stay',
            amount: 3_000,
            taxable: true,
          },
        ],
        checkInTime: '15:00',
        checkOutTime: '11:00',
        offers: null,
        rating: null,
      });
      expect(detail.address).toEqual({
        countryCode: 'US',
        postalCode: '00000',
        administrativeArea: 'Example State',
        locality: 'Example Bay',
        addressLine1: '103 Example Street',
        addressLine2: null,
        forms: null,
      });
    });

    it('adds the same live offers as search when a stay is given', async () => {
      const deps = depsFor(database().db);
      const stay = stayOf('2028-02-28', '2028-03-01');
      const detail = await getPropertyDetail(
        deps,
        { id: harborStay.property.id },
        { stay, occupancy: two },
      );
      const hit = (await searchProperties(deps, { stay, occupancy: two })).hits.find(
        (entry) => entry.slug === 'harbor-stay',
      );
      expect(detail.offers).toEqual(hit?.offers);
      expect(detail.rating).toEqual({ average: 8.5, count: 2, includesSamples: true });
      const oldTown = await getPropertyDetail(
        deps,
        { slug: 'old-town-stay' },
        { stay: stayOf('2028-03-03', '2028-03-04') },
      );
      expect(oldTown.offers).toEqual([]);
      expect(
        await codeOf(() =>
          getPropertyDetail(
            deps,
            { slug: 'old-town-stay' },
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
            { slug: 'old-town-stay' },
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
        { slug: 'isle\u0000stay' },
        { id: closed.property.id },
      ]) {
        expect(await codeOf(() => getPropertyDetail(deps, key))).toBe('PROPERTY_NOT_FOUND');
      }
    });
  });

  describe('ratings and reviews', () => {
    beforeAll(async () => {
      await insertPropertyContent(database().db, {
        propertyId: oldTownStay.property.id,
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
      expect(await getRatingSummary(deps, oldTownStay.property.id)).toEqual({
        average: 7.7,
        count: 3,
        includesSamples: false,
      });
      expect(await getRatingSummary(deps, harborStay.property.id)).toEqual({
        average: 8.5,
        count: 2,
        includesSamples: true,
      });
      expect(await getRatingSummary(deps, isleStay.property.id)).toBeNull();
      expect(await getRatingSummary(deps, 'nope')).toBeNull();
    });

    it('lists reviews newest first, or highest rated first, up to the limit', async () => {
      const deps = depsFor(database().db);
      const bodies = async (options?: Parameters<typeof listReviews>[2]) =>
        (await listReviews(deps, oldTownStay.property.id, options)).map((review) => review.body);
      expect(await bodies()).toEqual(['new', 'mid', 'old']);
      expect(await bodies({ order: 'top' })).toEqual(['new', 'old', 'mid']);
      expect(await bodies({ limit: 2 })).toEqual(['new', 'mid']);
      const [oldest] = await listReviews(deps, oldTownStay.property.id, {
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
        expect(await codeOf(() => listReviews(deps, oldTownStay.property.id, { limit }))).toBe(
          'VALIDATION_FAILED',
        );
      }
      expect(
        await codeOf(() =>
          listReviews(deps, oldTownStay.property.id, { order: 'oldest' as never }),
        ),
      ).toBe('VALIDATION_FAILED');
    });
  });
});

describeDb('searchProperties and getPropertyDetail across zones', (database) => {
  // 25 hours apart: at 05:00Z on 1 March 2028 it is 19:00 on 1 March in Kiritimati (UTC+14) and
  // 18:00 on 29 February in Pago Pago (UTC-11).
  const NOW = '2028-03-01T05:00:00.000Z';
  const kiritimati = buildPropertyFixture({
    n: 121,
    slug: 'line-islands-stay',
    property: { timezone: 'Pacific/Kiritimati' },
  });
  const pagoPago = buildPropertyFixture({
    n: 122,
    slug: 'samoa-stay',
    area: 'example-cove',
    property: { timezone: 'Pacific/Pago_Pago' },
  });
  const misnamed = buildPropertyFixture({ n: 123, slug: 'misnamed-zone', area: 'example-reef' });
  // VED is a current ISO 4217 code that Intl (ICU 78) does not know yet.
  const unpriced = buildPropertyFixture({
    n: 124,
    slug: 'unknown-currency',
    area: 'example-bight',
    property: { timezone: 'Pacific/Kiritimati' },
  });
  const deps = () => depsFor(database().db, NOW, { bookingHorizonDays: 3 });
  const slugs = async (checkIn: string, checkOut: string) =>
    (await searchProperties(deps(), { stay: stayOf(checkIn, checkOut), occupancy: two })).hits
      .map((hit) => hit.slug)
      .sort();

  beforeAll(async () => {
    const { db } = database();
    for (const fixture of [kiritimati, pagoPago, misnamed, unpriced]) {
      await insertPropertyFixture(db, fixture);
      await insertInventory(
        db,
        fixture.roomTypes.map((room) => ({
          roomTypeId: room.id,
          from: d('2028-02-25'),
          to: d('2028-03-15'),
          total: 2,
        })),
      );
    }
    // The database checks only the shape of a zone name, so a typo is stored.
    await db.orm.public.Property.where({ id: misnamed.property.id }).updateFirst({
      timezone: 'America/NewYork',
    });
    await db.orm.public.Property.where({ id: unpriced.property.id }).updateFirst({
      currency: 'VED',
    });
  });

  it("judges each property's stay against its own today and horizon", async () => {
    // 29 February is already past in Kiritimati and still today in Pago Pago.
    expect(await slugs('2028-02-29', '2028-03-02')).toEqual(['samoa-stay']);
    expect(await slugs('2028-03-01', '2028-03-02')).toEqual(['line-islands-stay', 'samoa-stay']);
    // Three days on from each today: 4 March is inside Kiritimati's horizon, past Pago Pago's.
    expect(await slugs('2028-03-04', '2028-03-05')).toEqual(['line-islands-stay']);
    expect(await codeOf(() => slugs('2028-02-28', '2028-03-01'))).toBe('STAY_IN_PAST');
  });

  it('leaves out a property whose stored zone or currency Intl does not know, and searches the others', async () => {
    expect(await slugs('2028-03-01', '2028-03-02')).toEqual(['line-islands-stay', 'samoa-stay']);
    const listed = await listProperties(deps(), {});
    expect(listed.properties.map((property) => property.slug)).toContain('misnamed-zone');
  });

  it("shows a property's offers only for a stay bookable in its own zone", async () => {
    const leapNight = { stay: stayOf('2028-02-29', '2028-03-01'), occupancy: two };
    const samoa = await getPropertyDetail(deps(), { slug: 'samoa-stay' }, leapNight);
    expect(samoa.timezone).toBe('Pacific/Pago_Pago');
    expect(samoa.offers?.length).toBeGreaterThan(0);
    expect(
      await codeOf(() => getPropertyDetail(deps(), { slug: 'line-islands-stay' }, leapNight)),
    ).toBe('STAY_IN_PAST');
    const late = { stay: stayOf('2028-03-04', '2028-03-05'), occupancy: two };
    expect(
      (await getPropertyDetail(deps(), { slug: 'line-islands-stay' }, late)).offers?.length,
    ).toBeGreaterThan(0);
    expect(await codeOf(() => getPropertyDetail(deps(), { slug: 'samoa-stay' }, late))).toBe(
      'STAY_TOO_FAR_AHEAD',
    );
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
      location: { latitude: 10.5, longitude: 20.5 },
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
  const suite = fixture.roomTypes[0];
  const twin = fixture.roomTypes[1];

  beforeAll(async () => {
    const { db } = database();
    if (!suite || !twin) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, [
      { roomTypeId: suite.id, from: d('2027-01-01'), to: d('2028-07-01'), total: 1 },
      { roomTypeId: twin.id, from: d('2027-01-01'), to: d('2028-07-01'), total: 2 },
    ]);
    const nonrefTwin = fixture.ratePlans.find(
      (plan) => plan.roomTypeId === twin.id && !plan.refundable,
    );
    await insertPropertyContent(db, {
      propertyId: fixture.property.id,
      rateDays: [{ ratePlanId: nonrefTwin?.id ?? '', date: d('2028-02-28'), nightlyRate: 10_000 }],
    });
    // 1 March: every room booked. 2 March: both room types stopped. 4 March: only the suite booked.
    await book(db, 4011, fixture, suite.id, stayOf('2028-03-01', '2028-03-02'), 1);
    await book(db, 4012, fixture, twin.id, stayOf('2028-03-01', '2028-03-02'), 2);
    await db.orm.public.InventoryDay.where({ date: '2028-03-02' }).updateAndCount({
      stopSell: true,
    });
    await book(db, 4013, fixture, suite.id, stayOf('2028-03-04', '2028-03-05'), 1);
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

  it('gives the lowest rate of one room for one night as entered and its tax beside it, before fees; a RateDay override sets it', async () => {
    const nights = byDate(
      await getPropertyCalendar(depsFor(database().db), query('2028-02-25', '2028-03-06')),
    );
    // The cheapest plan is the non-refundable twin: 26,000 x 90% = 23,400, plus 2,340 tax on top.
    expect(nights.get('2028-02-29')).toEqual({
      date: '2028-02-29',
      checkInAllowed: true,
      roomTypeIds: [suite?.id, twin?.id],
      fromNightly: 23_400,
      fromNightlyTax: 2_340,
      taxIncluded: false,
    });
    expect(nights.get('2028-02-28')).toMatchObject({ fromNightly: 10_000, fromNightlyTax: 1_000 });
    expect(nights.get('2028-03-04')).toEqual({
      date: '2028-03-04',
      checkInAllowed: true,
      roomTypeIds: [twin?.id],
      fromNightly: 23_400,
      fromNightlyTax: 2_340,
      taxIncluded: false,
    });
    const suiteOnly = byDate(
      await getPropertyCalendar(
        depsFor(database().db),
        query('2028-02-29', '2028-03-01', { adults: 3, children: 1, rooms: 1 }),
      ),
    );
    // Non-refundable suite: 30,000 x 90% = 27,000, plus 2,700 tax.
    expect(suiteOnly.get('2028-02-29')).toEqual({
      date: '2028-02-29',
      checkInAllowed: true,
      roomTypeIds: [suite?.id],
      fromNightly: 27_000,
      fromNightlyTax: 2_700,
      taxIncluded: false,
    });
  });

  it('closes fully booked and stopped nights', async () => {
    const nights = byDate(
      await getPropertyCalendar(depsFor(database().db), query('2028-02-29', '2028-03-04')),
    );
    expect(nights.get('2028-03-01')).toEqual({
      date: '2028-03-01',
      checkInAllowed: true,
      roomTypeIds: [],
      fromNightly: null,
      fromNightlyTax: null,
      taxIncluded: false,
    });
    expect(nights.get('2028-03-02')).toEqual({
      date: '2028-03-02',
      checkInAllowed: true,
      roomTypeIds: [],
      fromNightly: null,
      fromNightlyTax: null,
      taxIncluded: false,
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
      checkInAllowed: true,
      roomTypeIds: [],
      fromNightly: null,
      fromNightlyTax: null,
      taxIncluded: false,
    });
  });

  it('frees a night the moment its hold expires, before any sweep', async () => {
    const { db } = database();
    if (!suite || !twin) throw new Error('fixture shape');
    const expiresAt = new Date(Date.parse(FIXED_NOW) + 15 * 60_000);
    const first = await holdRooms(db, fixture, suite.id, [d('2028-03-03')], 1, expiresAt);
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
    ).toEqual([suite.id, twin.id]);
  });

  it("leaves nights before the property's today (UTC+12) and past a stay from the last check-in day empty", async () => {
    const { db } = database();
    // 2028-02-24 23:30 at UTC+12 is still the 24th there.
    const nights = await getPropertyCalendar(
      depsFor(db, '2028-02-24T11:30:00.000Z', { bookingHorizonDays: 3, maxStayNights: 2 }),
      query('2028-02-22', '2028-03-01'),
    );
    // Check-in up to the 27th; a two-night stay from it also takes the 28th.
    expect(
      nights.map((entry) => [entry.date, entry.roomTypeIds.length, entry.checkInAllowed]),
    ).toEqual([
      ['2028-02-22', 0, false],
      ['2028-02-23', 0, false],
      ['2028-02-24', 2, true],
      ['2028-02-25', 2, true],
      ['2028-02-26', 2, true],
      ['2028-02-27', 2, true],
      ['2028-02-28', 2, false],
      ['2028-02-29', 0, false],
    ]);
    expect(nights.find((entry) => entry.date === '2028-02-28')?.fromNightly).not.toBeNull();
    expect(
      nights
        .filter((entry) => entry.roomTypeIds.length === 0)
        .every((entry) => entry.fromNightly === null && entry.fromNightlyTax === null),
    ).toBe(true);
    // 12:30 UTC on the 24th is already 00:30 on the 25th there: the 24th is in the past.
    const nextDay = await getPropertyCalendar(
      depsFor(db, '2028-02-24T12:30:00.000Z', { bookingHorizonDays: 3, maxStayNights: 1 }),
      query('2028-02-24', '2028-03-01'),
    );
    expect(
      nextDay.map((entry) => [entry.date, entry.roomTypeIds.length, entry.checkInAllowed]),
    ).toEqual([
      ['2028-02-24', 0, false],
      ['2028-02-25', 2, true],
      ['2028-02-26', 2, true],
      ['2028-02-27', 2, true],
      ['2028-02-28', 2, true],
      ['2028-02-29', 0, false],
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

describeDb('getPropertyCalendar where prices include the tax', (database) => {
  const fixture = buildPropertyFixture({
    n: 402,
    slug: 'calendar-included',
    tiers: [{ code: 'villa', kind: 'suite' }],
    nightlyRate: 38_000,
    property: { currency: 'JPY', pricesIncludeTax: true, taxBasisPoints: 1000 },
  });

  beforeAll(async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, [
      {
        roomTypeId: fixture.roomTypes[0]?.id ?? '',
        from: d('2028-03-01'),
        to: d('2028-04-01'),
        total: 1,
      },
    ]);
  });

  it('gives the entered price, which already holds its tax, and the part of it that is tax', async () => {
    const nights = await getPropertyCalendar(depsFor(database().db), {
      propertyId: fixture.property.id,
      from: d('2028-03-10'),
      to: d('2028-03-11'),
      occupancy: two,
    });
    // The non-refundable plan, 34,200 as entered; of it 34,200 x 1000 / 11,000 = 3,109 is tax.
    expect(nights).toEqual([
      {
        date: '2028-03-10',
        checkInAllowed: true,
        roomTypeIds: [fixture.roomTypes[0]?.id],
        fromNightly: 34_200,
        fromNightlyTax: 3_109,
        taxIncluded: true,
      },
    ]);
  });
});

describeDb('inactive room types and rate plans', (database) => {
  // Top tier: both plans retired. Deluxe: the room type retired. Standard: only its flexible plan sells.
  const fixture = buildPropertyFixture({
    n: 105,
    slug: 'retired-stay',
    tiers: [{ code: 'top', kind: 'suite' }, { code: 'deluxe', kind: 'deluxe' }, 'standard'],
  });
  const top = roomOf(fixture, 'top');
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
    await orm.RatePlan.where({ roomTypeId: top.id }).updateAndCount({ active: false });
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
    expect(detail.roomTypes.map((room) => room.code)).toEqual(['top_room', 'standard_room']);
    expect(offered(detail.offers ?? [])).toEqual([['standard_room', ['flex']]]);
  });

  it('the calendar opens and prices only active room types with an active plan', async () => {
    const nights = await getPropertyCalendar(depsFor(database().db), {
      propertyId: fixture.property.id,
      from: d('2028-03-10'),
      to: d('2028-03-11'),
      occupancy: two,
    });
    // The standard flexible plan: 22,000, plus 2,200 tax. Its cheaper non-refundable plan is retired.
    expect(nights).toEqual([
      {
        date: '2028-03-10',
        checkInAllowed: true,
        roomTypeIds: [standard.id],
        fromNightly: 22_000,
        fromNightlyTax: 2_200,
        taxIncluded: false,
      },
    ]);
  });
});
