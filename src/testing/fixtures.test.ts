import { describe, expect, it } from 'vitest';
import { assertTierLadder } from '../core/tiers.ts';
import { buildPropertyFixture, sameText } from './fixtures.ts';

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
    expect(fixture.roomTypes[0]).toMatchObject({ kingBeds: 2, queenBeds: 0, sofaBeds: 0 });
    expect(fixture.property).toMatchObject({ checkInTime: '15:00', checkOutTime: '11:00' });
    expect(fixture.region).toEqual({ code: 'okinawa', name: sameText('Okinawa'), sortOrder: 0 });
    expect(fixture.area.code).toBe('chatan');
  });

  it('takes names, times, places, tier names, beds and rates from the options', () => {
    const name = { en: 'Sea House', ja: 'シーハウス', zhCN: '海屋', zhTW: '海屋', ko: '씨하우스' };
    const fixture = buildPropertyFixture({
      n: 8,
      region: { code: 'miyako', name: sameText('Miyako'), sortOrder: 2 },
      area: 'irabu',
      tiers: [
        { code: 'royal', kind: 'suite', name: sameText('Royal Family Suite') },
        { code: 'family', kind: 'suite', name: sameText('Family Suite') },
        'studio',
      ],
      property: { name, checkInTime: '16:00', checkOutTime: '10:00' },
      roomTypes: {
        royal: { sofaBeds: 1, maxGuests: 5 },
        family: {
          kingBeds: 1,
          singleBeds: 2,
          name: sameText('Family room'),
          nightlyRateYen: 20_000,
        },
      },
    });
    expect(fixture.property).toMatchObject({
      name,
      checkInTime: '16:00',
      checkOutTime: '10:00',
      region: 'miyako',
      area: 'irabu',
    });
    expect(fixture.region.sortOrder).toBe(2);
    expect(fixture.area.name).toEqual(sameText('Irabu'));
    expect(fixture.tiers.map((tier) => [tier.rank, tier.kind, tier.name.en])).toEqual([
      [0, 'suite', 'Royal Family Suite'],
      [1, 'suite', 'Family Suite'],
      [2, 'standard', 'studio'],
    ]);
    expect(fixture.roomTypes[0]).toMatchObject({ kingBeds: 2, sofaBeds: 1, maxGuests: 5 });
    expect(fixture.roomTypes[1]).toMatchObject({ kingBeds: 1, singleBeds: 2 });
    expect(fixture.roomTypes[1]?.name.en).toBe('Family room');
    expect(fixture.ratePlans.map((plan) => plan.nightlyRateYen)).toEqual([
      30_000, 27_000, 20_000, 18_000, 22_000, 19_800,
    ]);
  });
});
