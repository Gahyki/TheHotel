import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import { assertTierLadder } from '../core/tiers.ts';
import { LOCALES, type LocalizedText, TIER_KINDS } from '../core/types.ts';
import { addDays, compareIsoDates, eachNight } from '../dates/calendar.ts';
import { createTestClock, FIXED_NOW } from './clock.ts';
import { buildDemoSeed } from './seed.ts';

const SEASON = '2026-12-29T03:00:00.000Z';

function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (value && typeof value === 'object') return Object.values(value).flatMap(texts);
  return [];
}

describe('buildDemoSeed', () => {
  it('is deterministic for a clock, and each seed is its own copy', () => {
    const first = buildDemoSeed({ clock: createTestClock(SEASON) });
    const name = first.amenities[0]?.name;
    if (name) name.en = 'changed';
    const property = first.properties[0]?.property;
    if (property) property.name.ja = 'changed';
    expect(buildDemoSeed({ clock: createTestClock(SEASON) }).amenities[0]?.name.en).not.toBe(
      'changed',
    );
    expect(
      buildDemoSeed({ clock: createTestClock(SEASON) }).properties[0]?.property.name.ja,
    ).not.toBe('changed');
    expect(buildDemoSeed({ clock: createTestClock(SEASON) })).toEqual(
      buildDemoSeed({ clock: createTestClock(SEASON) }),
    );
    expect(buildDemoSeed({ clock: createTestClock(FIXED_NOW) })).not.toEqual(
      buildDemoSeed({ clock: createTestClock(SEASON) }),
    );
  });

  it('targets the next 29 February inside the horizon, or none', () => {
    const season = buildDemoSeed({ clock: createTestClock(SEASON) });
    expect(season.today).toBe('2026-12-29');
    expect(season.leapDay).toBe('2028-02-29');
    expect(season.leapStay).toEqual({ checkIn: '2028-02-28', checkOut: '2028-03-01' });

    const after = buildDemoSeed({ clock: createTestClock('2028-03-01T03:00:00.000Z') });
    expect(after.leapDay).toBeNull();
    expect(after.leapStay).toBeNull();
    const nights = after.bookings.flatMap((booking) => eachNight(booking.stay));
    expect(nights.some((night) => night.endsWith('-02-29'))).toBe(false);
    expect(
      after.content
        .flatMap((content) => content.rateDays ?? [])
        .some((day) => day.date.endsWith('-02-29')),
    ).toBe(false);

    const short = buildDemoSeed({ clock: createTestClock(SEASON), bookingHorizonDays: 400 });
    expect(short.leapDay).toBeNull();
    expect(buildDemoSeed({ clock: createTestClock(SEASON), bookingHorizonDays: 427 }).leapDay).toBe(
      '2028-02-29',
    );
    expect(
      buildDemoSeed({ clock: createTestClock(SEASON), bookingHorizonDays: 426 }).leapDay,
    ).toBeNull();
    // On 29 February itself the leap stay starts that day.
    const leap = buildDemoSeed({ clock: createTestClock('2028-02-29T03:00:00.000Z') });
    expect(leap.leapStay).toEqual({ checkIn: '2028-02-29', checkOut: '2028-03-01' });
  });

  it('has three or more properties in two regions and several areas, each with its own ladder and top tier', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON) });
    expect(seed.properties.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seed.properties.map((p) => p.region.code)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(seed.properties.map((p) => `${p.region.code}/${p.area.code}`)).size).toBe(
      seed.properties.length,
    );
    const ladders = seed.properties.map((p) => p.tiers.map((tier) => tier.kind).join('>'));
    expect(new Set(ladders).size).toBe(seed.properties.length);
    expect(ladders).toEqual([
      'suite>suite>deluxe>standard',
      'deluxe>superior>standard',
      'suite>suite>deluxe',
    ]);
    expect(seed.properties.map((p) => p.tiers[0]?.name.en)).toEqual([
      'Double King',
      'Grand Loft',
      'Reef Villa',
    ]);
    for (const property of seed.properties) {
      expect(() => assertTierLadder(property.tiers)).not.toThrow();
      expect(
        property.tiers.every((tier) => (TIER_KINDS as readonly string[]).includes(tier.kind)),
      ).toBe(true);
      expect(property.roomTypes.map((room) => room.tierId)).toEqual(
        property.tiers.map((tier) => tier.id),
      );
    }
    const doubleKing = seed.properties[0]?.roomTypes[0];
    expect(doubleKing).toMatchObject({ code: 'double_king_room', kingBeds: 2 });
  });

  it('localizes every name in all five locales with original copy', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON) });
    const localized: LocalizedText[] = [
      ...seed.properties.flatMap((p) => [
        p.region.name,
        p.area.name,
        p.property.name,
        p.property.tagline,
        p.property.description,
        p.policy.name,
        ...p.tiers.map((t) => t.name),
        ...p.roomTypes.flatMap((r) => [r.name, r.description]),
        ...p.ratePlans.map((r) => r.name),
        ...p.fees.map((f) => f.name),
      ]),
      ...seed.amenities.map((a) => a.name),
      ...seed.content.flatMap((c) => [
        ...(c.photos ?? []).map((p) => p.alt),
        ...(c.nearby ?? []).map((n) => n.name),
      ]),
    ];
    for (const text of localized) {
      expect(Object.keys(text).sort()).toEqual(['en', 'ja', 'ko', 'zhCN', 'zhTW']);
      expect(Object.values(text).every((value) => value.trim().length > 0)).toBe(true);
      expect(text.ja).not.toBe(text.en);
      expect(text.ko).toMatch(/[\uac00-\ud7af]/);
    }
    for (const text of texts(seed)) expect(text).not.toContain('\ufffd');
    const property = seed.properties[0]?.property;
    expect(property?.name.zhTW).toMatch(/[\u4e00-\u9fff]/);
    expect(property?.name.ja).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
  });

  it('has amenities, placeholder photos with a cover each, nearby places, sample reviews in every locale and a rate override', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON) });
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
      expect((content.nearby ?? []).length).toBeGreaterThanOrEqual(3);
      const reviews = content.reviews ?? [];
      expect(reviews.every((review) => review.source === 'sample')).toBe(true);
      expect(new Set(reviews.map((review) => review.locale))).toEqual(new Set(LOCALES));
      expect(
        reviews.every((review) => compareIsoDates(review.stayedOn ?? seed.today, seed.today) < 0),
      ).toBe(true);
    }
    const rateDays = seed.content.flatMap((content) => content.rateDays ?? []);
    expect(rateDays.length).toBeGreaterThan(0);
    expect(rateDays.map((day) => day.date)).toContain('2028-02-29');
    const supermarket = seed.content[0]?.nearby?.find((place) => place.kind === 'supermarket');
    expect(supermarket).toMatchObject({ mode: 'on_foot' });
  });

  it('opens every room type from today through the longest stay from the last check-in, with stop-sell nights on one', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON) });
    const lastCheckIn = addDays(seed.today, DEFAULT_SETTINGS.bookingHorizonDays);
    const lastNightOfLongestStay = addDays(lastCheckIn, DEFAULT_SETTINGS.maxStayNights - 1);
    for (const property of seed.properties) {
      for (const room of property.roomTypes) {
        const ranges = seed.inventory.filter((range) => range.roomTypeId === room.id);
        const nights = ranges.flatMap((range) =>
          eachNight({ checkIn: range.from, checkOut: range.to }),
        );
        expect(nights[0]).toBe(seed.today);
        expect(new Set(nights).size).toBe(nights.length);
        expect(nights).toContain(lastCheckIn);
        expect(nights).toContain(lastNightOfLongestStay);
        expect(nights).toContain('2028-02-29');
      }
    }
    expect(seed.inventory.some((range) => range.stopSell)).toBe(true);
  });

  it('books every room of the fully booked nights, a same-day arrival and a stay across leapDay, without overselling', () => {
    const seed = buildDemoSeed({ clock: createTestClock(SEASON) });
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
    expect(seed.bookings.some((booking) => booking.stay.checkIn === seed.today)).toBe(true);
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
    expect(new Set(seed.bookings.map((booking) => booking.guest.locale))).toEqual(new Set(LOCALES));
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
