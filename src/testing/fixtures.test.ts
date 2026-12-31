import { describe, expect, it } from 'vitest';
import { assertTierLadder } from '../core/tiers.ts';
import type { IsoDate } from '../core/types.ts';
import { instantToLocal, isTimeZone, localToInstant } from '../dates/calendar.ts';
import { FIXED_NOW } from './clock.ts';
import { buildPropertyFixture, FIXTURE_CURRENCY, FIXTURE_TIME_ZONE, sameText } from './fixtures.ts';

describe('the fixtures default zone and clock', () => {
  it('is a fixed offset whose date at FIXED_NOW is already a day ahead of the UTC date', () => {
    expect(isTimeZone(FIXTURE_TIME_ZONE)).toBe(true);
    expect(FIXED_NOW.slice(0, 10)).toBe('2028-02-24');
    expect(instantToLocal(new Date(FIXED_NOW), FIXTURE_TIME_ZONE)).toMatchObject({
      date: '2028-02-25',
      time: '10:00',
    });
    expect(localToInstant('2028-02-25' as IsoDate, '15:00', FIXTURE_TIME_ZONE).toISOString()).toBe(
      '2028-02-25T03:00:00.000Z',
    );
  });
});

describe('buildPropertyFixture', () => {
  it('is deterministic, with a generic two-tier ladder by default', () => {
    const fixture = buildPropertyFixture({ n: 7 });
    expect(buildPropertyFixture({ n: 7 })).toEqual(fixture);
    expect(() => assertTierLadder(fixture.tiers)).not.toThrow();
    expect(fixture.tiers.map(({ rank, kind, code, name }) => [rank, kind, code, name.en])).toEqual([
      [0, 'suite', 'suite', 'Suite'],
      [1, 'standard', 'standard_twin', 'standard_twin'],
    ]);
    expect(fixture.roomTypes.map((room) => [room.code, room.tierId])).toEqual([
      ['suite_room', fixture.tiers[0]?.id],
      ['standard_twin_room', fixture.tiers[1]?.id],
    ]);
    for (const room of fixture.roomTypes) {
      expect(room).toMatchObject({
        kingBeds: 0,
        queenBeds: 0,
        doubleBeds: 2,
        singleBeds: 0,
        sofaBeds: 0,
      });
    }
    expect(fixture.property).toMatchObject({
      checkInTime: '15:00',
      checkOutTime: '11:00',
      timezone: FIXTURE_TIME_ZONE,
      currency: FIXTURE_CURRENCY,
      taxBasisPoints: 1000,
      pricesIncludeTax: false,
      taxRounding: 'half_up',
      locality: 'Example Bay',
      addressForms: null,
    });
    expect(fixture.region).toEqual({
      code: 'example-coast',
      name: sameText('Example Coast'),
      sortOrder: 0,
    });
    expect(fixture.area.code).toBe('example-bay');
  });

  it('takes names, times, places, tier names, beds and rates from the options', () => {
    const name = { en: 'Sea House', ja: 'シーハウス', 'zh-TW': '海屋', ko: '씨하우스' };
    const fixture = buildPropertyFixture({
      n: 8,
      region: { code: 'example-isles', name: sameText('Example Isles'), sortOrder: 2 },
      area: 'example-cove',
      tiers: [
        { code: 'tower', kind: 'suite', name: sameText('Tower Suite') },
        { code: 'family', kind: 'suite', name: sameText('Courtyard Suite') },
        'studio',
      ],
      property: {
        name,
        checkInTime: '16:00',
        checkOutTime: '10:00',
        timezone: 'Australia/Lord_Howe',
        currency: 'AUD',
      },
      roomTypes: {
        tower: { sofaBeds: 1, maxGuests: 5 },
        family: {
          kingBeds: 1,
          singleBeds: 2,
          name: sameText('Family room'),
          nightlyRate: 20_000,
        },
      },
    });
    expect(fixture.property).toMatchObject({
      name,
      checkInTime: '16:00',
      checkOutTime: '10:00',
      region: 'example-isles',
      area: 'example-cove',
      timezone: 'Australia/Lord_Howe',
      currency: 'AUD',
    });
    expect(fixture.region.sortOrder).toBe(2);
    expect(fixture.area.name).toEqual(sameText('Example Cove'));
    expect(fixture.tiers.map((tier) => [tier.rank, tier.kind, tier.name.en])).toEqual([
      [0, 'suite', 'Tower Suite'],
      [1, 'suite', 'Courtyard Suite'],
      [2, 'standard', 'studio'],
    ]);
    expect(fixture.roomTypes[0]).toMatchObject({
      kingBeds: 0,
      doubleBeds: 2,
      sofaBeds: 1,
      maxGuests: 5,
    });
    expect(fixture.roomTypes[1]).toMatchObject({ kingBeds: 1, singleBeds: 2 });
    expect(fixture.roomTypes[1]?.name.en).toBe('Family room');
    expect(fixture.ratePlans.map((plan) => plan.nightlyRate)).toEqual([
      30_000, 27_000, 20_000, 18_000, 22_000, 19_800,
    ]);
  });
});
