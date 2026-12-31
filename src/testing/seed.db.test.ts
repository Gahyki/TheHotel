import { beforeAll, expect, it } from 'vitest';
import { createHotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import { assertTierLadder } from '../core/tiers.ts';
import { addDays, assertBookableStay } from '../dates/calendar.ts';
import { getAvailability } from '../inventory/availability.ts';
import { listProperties } from '../search/list.ts';
import { searchProperties } from '../search/search.ts';
import { findInventoryDrift } from './bookings.ts';
import { createTestClock } from './clock.ts';
import { type DemoSeed, seedDemoData } from './seed.ts';
import { TEST_SETTINGS } from './settings.ts';
import { describeDb } from './vitest.ts';

const SEASON = '2026-12-29T03:00:00.000Z';

describeDb('seedDemoData', (database) => {
  const clock = createTestClock(SEASON);
  let seed: DemoSeed;

  beforeAll(async () => {
    seed = await seedDemoData(database().db, { clock, ...TEST_SETTINGS });
  });

  it('loads into an empty database with sound tier ladders and no inventory drift', async () => {
    const { db } = database();
    const orm = db.orm.public;
    expect(seed.today).toBe('2026-12-29');
    expect(seed.leapDay).toBe('2028-02-29');
    const properties = await orm.Property.include('tiers').all();
    expect(properties).toHaveLength(seed.properties.length);
    for (const property of properties) expect(() => assertTierLadder(property.tiers)).not.toThrow();
    expect(await findInventoryDrift(db)).toEqual([]);
    expect(await orm.Booking.where({ status: 'confirmed' }).all()).toHaveLength(
      seed.bookings.length,
    );
    const reviews = await orm.Review.all();
    expect(reviews.length).toBeGreaterThan(0);
    expect(reviews.every((review) => review.source === 'sample')).toBe(true);
    expect((await orm.RateDay.all()).length).toBeGreaterThan(0);
    expect((await orm.NearbyPlace.all()).length).toBeGreaterThan(0);
    const bookings = await orm.Booking.all();
    for (const booking of bookings) {
      const tax = booking.taxIncluded ? 0 : booking.taxAmount;
      expect(booking.total).toBe(booking.roomSubtotal + booking.feeTotal + tax);
      const property = seed.properties.find((entry) => entry.property.id === booking.propertyId);
      expect(booking.currency).toBe(property?.property.currency);
      expect(booking.policyText.length).toBeGreaterThan(0);
      expect(booking.policyLocale).toBe(booking.locale);
    }
    // Written with the site's catalogs, in each guest's site locale.
    const japanese = bookings.filter((booking) => booking.locale === 'ja');
    expect(japanese.length).toBeGreaterThan(0);
    for (const booking of japanese) expect(booking.policyText).toMatch(/[\u3040-\u30ff]/);
    const methods = new Set(bookings.map((booking) => booking.paymentMethod));
    expect([...methods].every((id) => TEST_SETTINGS.paymentMethods.includes(id))).toBe(true);
  });

  it('keeps a stay across 29 February 2028 bookable from 2026-12-29 under the defaults', async () => {
    const deps = createHotelDeps({ db: database().db, clock, settings: TEST_SETTINGS });
    const leapStay = seed.leapStay;
    if (!leapStay) throw new Error('expected a leap stay');
    for (const { property } of seed.properties) {
      expect(() =>
        assertBookableStay(leapStay, {
          now: clock.now(),
          timeZone: property.timezone,
          settings: deps.settings,
        }),
      ).not.toThrow();
    }
    const roomTypeIds = seed.properties.flatMap((property) =>
      property.roomTypes.map((room) => room.id),
    );
    const availability = await getAvailability(deps, { roomTypeIds, stay: leapStay });
    expect(availability.every((entry) => entry.availableRooms > 0)).toBe(true);
    const result = await searchProperties(deps, {
      stay: leapStay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    // Listed by region, then area: the two coast properties before the hills one.
    expect(result.hits.map((hit) => [hit.slug, hit.currency, hit.offers[0]?.tier.name.en])).toEqual(
      [
        ['example-bay-suites', 'USD', 'Harbor Suite'],
        ['example-isle-villas', 'JPY', 'Lagoon Villa'],
        ['example-fells-lodge', 'GBP', 'Loft Studio'],
      ],
    );
  });

  it('has same-day rooms and fully booked nights that search leaves out', async () => {
    const deps = createHotelDeps({ db: database().db, clock, settings: TEST_SETTINGS });
    const sameDay = await searchProperties(deps, {
      stay: { checkIn: seed.today, checkOut: addDays(seed.today, 1) },
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    expect(sameDay.hits).toHaveLength(seed.properties.length);
    for (const entry of seed.fullyBooked) {
      const [availability] = await getAvailability(deps, {
        roomTypeIds: [entry.roomTypeId],
        stay: entry.stay,
      });
      expect(availability?.availableRooms).toBe(0);
    }
    const soldOut = seed.fullyBooked.at(-1);
    if (!soldOut) throw new Error('expected a sold-out stay');
    const result = await searchProperties(deps, {
      stay: soldOut.stay,
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    expect(result.hits.map((hit) => hit.propertyId)).not.toContain(soldOut.propertyId);
    expect(result.hits.length).toBe(seed.properties.length - 1);
    const list = await listProperties(deps);
    expect(list.rating?.includesSamples).toBe(true);
    expect(
      list.properties.every((property) => property.photo?.src.startsWith('/demo/photos/')),
    ).toBe(true);
  });

  it('refuses to seed a database that already has properties', async () => {
    const error = await seedDemoData(database().db, { clock, ...TEST_SETTINGS }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HotelError);
    expect((error as HotelError).code).toBe('CONFLICT');
  });
});

describeDb('seedDemoData after the leap day', (database) => {
  it('seeds no leap stay once the next 29 February is beyond the 540-day horizon', async () => {
    const { db } = database();
    const seed = await seedDemoData(db, {
      clock: createTestClock('2028-03-01T03:00:00.000Z'),
      ...TEST_SETTINGS,
    });
    expect(seed.leapDay).toBeNull();
    expect(seed.leapStay).toBeNull();
    expect(await findInventoryDrift(db)).toEqual([]);
    const bookings = await db.orm.public.Booking.all();
    expect(bookings).toHaveLength(seed.bookings.length);
    expect(
      bookings.some(
        (booking) => booking.checkIn <= '2028-02-29' && booking.checkOut > '2028-02-29',
      ),
    ).toBe(false);
  });
});

describeDb("seedDemoData with the site's own policy sentences", (database) => {
  it("writes each booking's policy text with the site's catalogs", async () => {
    const { db } = database();
    // TheHotel ships no German copy, so the site gives every sentence.
    const policy = {
      free: 'Kostenlose Stornierung bis {until}.',
      charge: 'Bis {until} kostet eine Stornierung {percent} des Gesamtpreises.',
      between: 'Nach {from} und bis {until} kostet eine Stornierung {percent} des Gesamtpreises.',
      after: 'Nach {from} kosten eine Stornierung oder Nichterscheinen 100 % des Gesamtpreises.',
      always: 'Eine Stornierung oder Nichterscheinen kostet jederzeit 100 % des Gesamtpreises.',
      nonRefundable:
        'Dieser Tarif ist nicht erstattbar: eine Stornierung oder Nichterscheinen kostet 100 % des Gesamtpreises.',
      footer: 'Uhrzeiten: Ortszeit ({zone}). Anreise: {checkIn}.',
    };
    const seed = await seedDemoData(db, {
      clock: createTestClock(SEASON),
      i18n: {
        locales: ['de', 'en'],
        defaultLocale: 'de',
        messages: { de: { policy } },
      },
      paymentMethods: ['invoice'],
    });
    const bookings = await db.orm.public.Booking.all();
    expect(bookings).toHaveLength(seed.bookings.length);
    expect(bookings.map((booking) => booking.locale)).toContain('de');
    for (const booking of bookings.filter((entry) => entry.locale === 'de')) {
      expect(booking.policyText.split('\n').at(-1)).toMatch(/^Uhrzeiten: Ortszeit \(/);
    }
    expect(new Set(bookings.map((booking) => booking.paymentMethod))).toEqual(new Set(['invoice']));
  });
});
