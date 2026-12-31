import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isCurrencyCode } from '../core/money.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import { assertTierLadder } from '../core/tiers.ts';
import { TIER_KINDS } from '../core/types.ts';
import { addDays, compareIsoDates, eachNight, isTimeZone } from '../dates/calendar.ts';
import { createTestClock, FIXED_NOW } from './clock.ts';
import { buildDemoSeed } from './seed.ts';
import { TEST_SETTINGS } from './settings.ts';

// 12:00 in Tokyo, 03:00 in London and still 22:00 on the 28th in New York.
const SEASON = '2026-12-29T03:00:00.000Z';

function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (value && typeof value === 'object') return Object.values(value).flatMap(texts);
  return [];
}

describe('buildDemoSeed', () => {
  it("books its guests in the site's locales and with the site's payment methods", () => {
    const clock = createTestClock(SEASON);
    const site = (locales: string[], paymentMethods: string[]) =>
      buildDemoSeed({
        clock,
        i18n: { locales, defaultLocale: locales[0] as string },
        paymentMethods,
      });
    const narrow = site(['en', 'de'], ['card', 'bank_transfer']);
    expect(narrow.bookings.map((booking) => booking.guest.locale)).toEqual(
      narrow.bookings.map(() => 'en'),
    );
    expect(narrow.bookings.map((booking) => booking.paymentMethod)).toEqual([
      'card',
      'bank_transfer',
      'card',
      'bank_transfer',
      'card',
      'bank_transfer',
    ]);
    const wide = site(['es', 'ru', 'ar', 'ja', 'en'], ['invoice']);
    expect(wide.bookings.map((booking) => [booking.guest.email, booking.guest.locale])).toEqual([
      ['lucia.garcia@example.com', 'es'],
      ['anna.petrova@example.com', 'ru'],
      ['layla.haddad@example.com', 'ar'],
      ['sakura.tanaka@example.com', 'ja'],
      ['emma.wilson@example.com', 'en'],
      ['sakura.tanaka@example.com', 'ja'],
    ]);
    expect(wide.bookings.every((booking) => booking.paymentMethod === 'invoice')).toBe(true);
    expect(() => site(['en'], [])).toThrow(/payment methods/);
  });

  it('is deterministic for a clock, and each seed is its own copy', () => {
    const first = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    const name = first.amenities[0]?.name as Record<string, string> | undefined;
    if (name) name.en = 'changed';
    const property = first.properties[0]?.property;
    if (property) (property.name as Record<string, string>).es = 'changed';
    expect(
      buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS }).amenities[0]?.name.en,
    ).not.toBe('changed');
    expect(
      buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS }).properties[0]?.property
        .name.es,
    ).not.toBe('changed');
    expect(buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS })).toEqual(
      buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS }),
    );
    expect(buildDemoSeed({ clock: createTestClock(FIXED_NOW), ...TEST_SETTINGS })).not.toEqual(
      buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS }),
    );
  });

  it('dates each property from its own today, and names the latest of them', () => {
    const season = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    expect(season.today).toBe('2026-12-29');
    expect(season.properties.map((p) => season.todayByProperty[p.property.id])).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-29',
    ]);
  });

  it('targets the next 29 February inside the horizon at every property, or none', () => {
    const season = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    expect(season.leapDay).toBe('2028-02-29');
    expect(season.leapStay).toEqual({ checkIn: '2028-02-28', checkOut: '2028-03-01' });

    const after = buildDemoSeed({
      clock: createTestClock('2028-03-01T03:00:00.000Z'),
      ...TEST_SETTINGS,
    });
    expect(after.leapDay).toBeNull();
    expect(after.leapStay).toBeNull();
    const nights = after.bookings.flatMap((booking) => eachNight(booking.stay));
    expect(nights.some((night) => night.endsWith('-02-29'))).toBe(false);
    expect(
      after.content
        .flatMap((content) => content.rateDays ?? [])
        .some((day) => day.date.endsWith('-02-29')),
    ).toBe(false);

    const short = buildDemoSeed({
      clock: createTestClock(SEASON),
      ...TEST_SETTINGS,
      bookingHorizonDays: 400,
    });
    expect(short.leapDay).toBeNull();
    // New York's today is the 28th, so its horizon reaches 29 February 2028 a day later.
    expect(
      buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS, bookingHorizonDays: 428 })
        .leapDay,
    ).toBe('2028-02-29');
    expect(
      buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS, bookingHorizonDays: 427 })
        .leapDay,
    ).toBeNull();
    // On 29 February itself the leap stay starts that day.
    const leap = buildDemoSeed({
      clock: createTestClock('2028-02-29T03:00:00.000Z'),
      ...TEST_SETTINGS,
    });
    expect(leap.leapStay).toEqual({ checkIn: '2028-02-29', checkOut: '2028-03-01' });
  });

  it('has three invented properties in three zones and currencies, two regions, own ladders and top tiers', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    expect(seed.properties.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seed.properties.map((p) => p.region.code)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(seed.properties.map((p) => `${p.region.code}/${p.area.code}`)).size).toBe(
      seed.properties.length,
    );
    const ladders = seed.properties.map((p) => p.tiers.map((tier) => tier.kind).join('>'));
    expect(new Set(ladders).size).toBe(seed.properties.length);
    expect(ladders).toEqual(['suite>deluxe>standard', 'deluxe>standard', 'suite>standard']);
    expect(seed.properties.map((p) => p.tiers[0]?.name.en)).toEqual([
      'Harbor Suite',
      'Loft Studio',
      'Lagoon Villa',
    ]);
    expect(
      seed.properties.map(({ property: p }) => [
        p.timezone,
        p.currency,
        p.pricesIncludeTax,
        p.taxRounding,
      ]),
    ).toEqual([
      ['America/New_York', 'USD', false, 'half_up'],
      ['Europe/London', 'GBP', true, 'half_up'],
      ['Asia/Tokyo', 'JPY', true, 'ceil'],
    ]);
    // Three policy shapes: two windows, one free window, and a charge from booking on.
    expect(seed.properties.map((p) => p.policy.rules)).toEqual([
      [
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
      ],
      [{ hoursBeforeCheckIn: 168, chargeBasisPoints: 0 }],
      [{ hoursBeforeCheckIn: 240, chargeBasisPoints: 2000 }],
    ]);
    for (const { property } of seed.properties) {
      expect(isTimeZone(property.timezone)).toBe(true);
      expect(isCurrencyCode(property.currency)).toBe(true);
    }
    for (const property of seed.properties) {
      expect(() => assertTierLadder(property.tiers)).not.toThrow();
      expect(
        property.tiers.every((tier) => (TIER_KINDS as readonly string[]).includes(tier.kind)),
      ).toBe(true);
      expect(property.roomTypes.map((room) => room.tierId)).toEqual(
        property.tiers.map((tier) => tier.id),
      );
    }
    expect(seed.properties[0]?.roomTypes[0]).toMatchObject({
      code: 'harbor_suite_room',
      kingBeds: 1,
    });
  });

  it("names everything in English and its property's own language, and no real place", () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    // Each invented property's texts: English, and the language of its invented place.
    const languages = { 'example-bay-suites': 'es', 'example-isle-villas': 'ja' } as const;
    const second = (slug: string): string | undefined => languages[slug as keyof typeof languages];
    for (const [index, p] of seed.properties.entries()) {
      const own = ['en', second(p.property.slug)].filter(Boolean).sort();
      const content = seed.content[index];
      for (const text of [
        p.area.name,
        p.property.name,
        p.property.tagline,
        p.property.description,
        p.property.taxName,
        p.policy.name,
        ...p.tiers.map((t) => t.name),
        ...p.roomTypes.flatMap((r) => [r.name, r.description]),
        ...p.fees.map((f) => f.name),
        ...(content?.photos ?? []).map((photo) => photo.alt),
        ...(content?.nearby ?? []).map((place) => place.name),
      ]) {
        expect(Object.keys(text).sort(), p.property.slug).toEqual(own);
      }
      expect((content?.reviews ?? []).map((review) => review.locale)).toEqual([
        'en',
        second(p.property.slug) ?? 'en',
      ]);
    }
    // Text the properties share is in each of their languages.
    const shared = [
      ...seed.amenities.map((a) => a.name),
      ...seed.properties.flatMap((p) => p.ratePlans.map((r) => r.name)),
    ];
    for (const text of shared) expect(Object.keys(text).sort()).toEqual(['en', 'es', 'ja']);
    const scripts: Record<string, RegExp> = { ja: /[\u3040-\u30ff\u4e00-\u9fff]/, es: /\p{L}/u };
    for (const text of [...shared, ...seed.properties.map((p) => p.property.name)]) {
      for (const [locale, value] of Object.entries(text)) {
        expect(value.trim().length).toBeGreaterThan(0);
        if (locale !== 'en') expect(value).toMatch(scripts[locale] as RegExp);
      }
    }
    for (const text of texts(seed)) expect(text).not.toContain('\ufffd');
    // Real places and names of an earlier site, kept as SHA-256 hashes (with their length in
    // characters) so this public file names none. Every window of that length of every text,
    // lower-cased, is hashed and compared.
    const DENIED: ReadonlyArray<readonly [number, string]> = [
      [7, '8ca83b2f5cae02855d347a16444bf1264ffda0f2f84f84a018f3a5aa671017e7'],
      [6, 'd01dc754069804e35e82712908175da30895a87dd56902bb66b6fa8c10edd539'],
      [4, 'f5357e68be11abaa91c37ac98831f5e13f0c578cd304135de1ca6332378645e9'],
      [6, 'b75c9a55633bc690d54c20e192dde4c1d3b2062a33b59dd80bf462d59adb7916'],
      [5, 'fbf343d8ebd11222f236d8da9ebd87a9eb135d9301df77382b9b63816646db12'],
      [16, '7787fcfac0a0a4528a1049eaffe3332d6b6fde78de37c77287934e0ff38616ca'],
      [2, 'b16fa097dff082a33423be8d5d1d23293b20dd93199cd93db7473786c7a719ba'],
      [2, 'db774b30b70eb66c7357c3116b51eba6e1279f39b51d78557f4a48d87cda7eb0'],
      [2, 'c592d16b5f21a7d52718ba5e145661bd386544a140e51323e2163e1861c5655c'],
      [2, 'bca3bc5a2ca80f3e05043697fc4c496ec8e47e8e40f2c1b6f5dc6654002c2cca'],
      [11, '7874346af5e669f411382e3dc3778d8910100f786e3097a31e813e24f46274a2'],
    ];
    const hashes = new Set(DENIED.map(([, hash]) => hash));
    const lengths = new Set(DENIED.map(([length]) => length));
    const denied = (text: string) => {
      const chars = [...text.toLowerCase()];
      for (const length of lengths) {
        for (let at = 0; at + length <= chars.length; at++) {
          const window = chars.slice(at, at + length).join('');
          if (hashes.has(createHash('sha256').update(window).digest('hex'))) return true;
        }
      }
      return false;
    };
    // The guard itself: a planted name is found.
    expect(denied(`Welcome to ${['Na', 'ha'].join('')} Bay`)).toBe(true);
    const words = texts({
      ...seed,
      properties: seed.properties.map((p) => ({ ...p.property, timezone: '' })),
    });
    expect(words.filter(denied)).toEqual([]);
    expect(seed.properties.map((p) => p.property.name.en)).toEqual([
      'Example Bay Suites',
      'Example Fells Lodge',
      'Example Isle Villas',
    ]);
  });

  it('has amenities, placeholder photos with a cover each, nearby places, sample reviews and a rate override', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    expect(seed.amenities.length).toBeGreaterThan(0);
    for (const [index, content] of seed.content.entries()) {
      const fixture = seed.properties[index];
      expect(content.propertyId).toBe(fixture?.property.id);
      for (const code of content.amenityCodes ?? [])
        expect(seed.amenities.map((a) => a.code)).toContain(code);
      const photos = content.photos ?? [];
      expect(
        photos.every((photo) => photo.src.startsWith(`/demo/photos/${fixture?.property.slug}/`)),
      ).toBe(true);
      expect(photos.some((photo) => !photo.roomTypeId)).toBe(true);
      const reviews = content.reviews ?? [];
      expect(reviews.length).toBeGreaterThan(0);
      expect(reviews.every((review) => review.source === 'sample')).toBe(true);
      expect(reviews.every((review) => /sample|muestra|サンプル/i.test(review.body))).toBe(true);
      const today = seed.todayByProperty[content.propertyId] ?? seed.today;
      expect(reviews.every((review) => compareIsoDates(review.stayedOn ?? today, today) < 0)).toBe(
        true,
      );
    }
    expect((seed.content[0]?.nearby ?? []).length).toBeGreaterThanOrEqual(2);
    const rateDays = seed.content.flatMap((content) => content.rateDays ?? []);
    expect(rateDays.length).toBeGreaterThan(0);
    expect(rateDays.map((day) => day.date)).toContain('2028-02-29');
    const supermarket = seed.content[0]?.nearby?.find((place) => place.kind === 'supermarket');
    expect(supermarket).toMatchObject({ mode: 'on_foot' });
  });

  it("opens every room type from its property's today through the longest stay from the last check-in, with stop-sell nights on one", () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    for (const property of seed.properties) {
      const today = seed.todayByProperty[property.property.id] ?? seed.today;
      const lastCheckIn = addDays(today, DEFAULT_SETTINGS.bookingHorizonDays);
      const lastNightOfLongestStay = addDays(lastCheckIn, DEFAULT_SETTINGS.maxStayNights - 1);
      for (const room of property.roomTypes) {
        const ranges = seed.inventory.filter((range) => range.roomTypeId === room.id);
        const nights = ranges.flatMap((range) =>
          eachNight({ checkIn: range.from, checkOut: range.to }),
        );
        expect(nights[0]).toBe(today);
        expect(new Set(nights).size).toBe(nights.length);
        expect(nights).toContain(lastCheckIn);
        expect(nights).toContain(lastNightOfLongestStay);
        expect(nights).toContain('2028-02-29');
      }
    }
    expect(seed.inventory.some((range) => range.stopSell)).toBe(true);
  });

  it('books every room of the fully booked nights, a same-day arrival and a stay across leapDay, without overselling', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON), ...TEST_SETTINGS });
    const totals = new Map(seed.inventory.map((range) => [range.roomTypeId, range.total]));
    const booked = new Map<string, number>();
    for (const booking of seed.bookings) {
      for (const night of eachNight(booking.stay)) {
        const key = `${booking.roomTypeId}/${night}`;
        booked.set(key, (booked.get(key) ?? 0) + booking.occupancy.rooms);
      }
    }
    for (const [key, rooms] of booked)
      expect(rooms).toBeLessThanOrEqual(totals.get(key.split('/')[0] as string) ?? 0);
    for (const entry of seed.fullyBooked) {
      for (const night of eachNight(entry.stay)) {
        expect(booked.get(`${entry.roomTypeId}/${night}`)).toBe(totals.get(entry.roomTypeId));
      }
    }
    const soldOut = seed.properties.find((property) =>
      property.roomTypes.every((room) =>
        seed.fullyBooked.some((entry) => entry.roomTypeId === room.id),
      ),
    );
    expect(soldOut).toBeDefined();
    expect(
      seed.bookings.some(
        (booking) => booking.stay.checkIn === seed.todayByProperty[booking.propertyId],
      ),
    ).toBe(true);
    const leap = seed.bookings.find((booking) =>
      eachNight(booking.stay).includes('2028-02-29' as never),
    );
    expect(leap?.stay).toEqual(seed.leapStay);
    expect(booked.get(`${leap?.roomTypeId}/2028-02-29`)).toBeLessThan(
      totals.get(leap?.roomTypeId ?? '') ?? 0,
    );
    expect(new Set(seed.bookings.map((booking) => booking.reference)).size).toBe(
      seed.bookings.length,
    );
    // Under the test site's locales, the guests from Mexico, Russia and Egypt get its default.
    expect(new Set(seed.bookings.map((booking) => booking.guest.locale))).toEqual(
      new Set(['en', 'ja']),
    );
    expect(new Set(seed.bookings.map((booking) => booking.paymentMethod))).toEqual(
      new Set(TEST_SETTINGS.paymentMethods),
    );
    for (const booking of seed.bookings) {
      const room = seed.properties
        .flatMap((p) => p.roomTypes)
        .find((r) => r.id === booking.roomTypeId);
      const guests = booking.occupancy.adults + booking.occupancy.children;
      expect(guests).toBeLessThanOrEqual((room?.maxGuests ?? 0) * booking.occupancy.rooms);
      expect(booking.confirmedAt.getTime()).toBeLessThan(Date.parse(SEASON));
    }
  });
});
