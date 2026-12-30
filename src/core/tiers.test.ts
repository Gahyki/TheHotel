import { describe, expect, it } from 'vitest';
import { HotelError } from './errors.ts';
import { assertTierLadder, type TierPlace, tierAtLeast, tierKindAtLeast } from './tiers.ts';
import type { TierKind } from './types.ts';

const ladder = (...kinds: TierKind[]) => kinds.map((kind, rank) => ({ kind, rank }));

describe('tier ladder', () => {
  it('accepts any class on top, one tier or many, with classes that never rise', () => {
    for (const tiers of [
      ladder('suite'),
      ladder('standard'),
      ladder('suite', 'suite', 'suite'),
      ladder('deluxe', 'superior', 'standard'),
      ladder('suite', 'deluxe', 'deluxe', 'standard'),
      [
        { kind: 'standard' as const, rank: 1 },
        { kind: 'deluxe' as const, rank: 0 },
      ],
    ]) {
      expect(() => assertTierLadder(tiers)).not.toThrow();
    }
  });

  it('refuses no tiers, a gap, two tiers of one rank, a ladder not starting at 0, and a class that rises', () => {
    for (const tiers of [
      ladder(),
      [
        { kind: 'suite' as const, rank: 0 },
        { kind: 'standard' as const, rank: 2 },
      ],
      [
        { kind: 'suite' as const, rank: 0 },
        { kind: 'suite' as const, rank: 0 },
      ],
      [{ kind: 'suite' as const, rank: 1 }],
      ladder('deluxe', 'suite'),
      ladder('suite', 'standard', 'superior'),
    ]) {
      expect(() => assertTierLadder(tiers)).toThrow(HotelError);
    }
    expect(() => assertTierLadder(ladder('standard', 'suite'))).toThrow(
      expect.objectContaining({ code: 'TIER_LADDER_INVALID' }),
    );
  });

  it('orders classes best first', () => {
    expect(tierKindAtLeast('suite', 'deluxe')).toBe(true);
    expect(tierKindAtLeast('deluxe', 'deluxe')).toBe(true);
    expect(tierKindAtLeast('superior', 'deluxe')).toBe(false);
    expect(tierKindAtLeast('standard', 'standard')).toBe(true);
  });
});

describe('tierAtLeast (minTier)', () => {
  // A: Royal Family Suite > Large Family Suite > Family Suite, all suites.
  // B: Penthouse (suite) > Deluxe Twin (deluxe) > Standard Twin (standard).
  const a = (rank: number): TierPlace => ({ propertyId: 'a', rank, kind: 'suite' });
  const b = (rank: number, kind: TierKind): TierPlace => ({ propertyId: 'b', rank, kind });
  const ladderA = [a(0), a(1), a(2)];
  const ladderB = [b(0, 'suite'), b(1, 'deluxe'), b(2, 'standard')];

  it("keeps, in the chosen tier's property, that tier and the tiers ranked above it", () => {
    expect(ladderA.map((tier) => tierAtLeast(tier, a(1)))).toEqual([true, true, false]);
    expect(ladderA.map((tier) => tierAtLeast(tier, a(0)))).toEqual([true, false, false]);
    expect(ladderA.map((tier) => tierAtLeast(tier, a(2)))).toEqual([true, true, true]);
    expect(ladderB.map((tier) => tierAtLeast(tier, b(1, 'deluxe')))).toEqual([true, true, false]);
  });

  it('keeps, in another property, the tiers of the same class or better, whatever their rank', () => {
    expect(ladderB.map((tier) => tierAtLeast(tier, a(2)))).toEqual([true, false, false]);
    expect(ladderB.map((tier) => tierAtLeast(tier, a(0)))).toEqual([true, false, false]);
    expect(ladderA.map((tier) => tierAtLeast(tier, b(1, 'deluxe')))).toEqual([true, true, true]);
    expect(ladderA.map((tier) => tierAtLeast(tier, b(0, 'suite')))).toEqual([true, true, true]);
    expect(tierAtLeast(b(2, 'standard'), { propertyId: 'c', rank: 0, kind: 'deluxe' })).toBe(false);
  });
});
