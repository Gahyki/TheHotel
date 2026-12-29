import { describe, expect, it } from 'vitest';
import { HotelError } from './errors.ts';
import { assertTierLadder, tierKindAtLeast } from './tiers.ts';
import type { TierKind } from './types.ts';

const ladder = (...kinds: TierKind[]) => kinds.map((kind, rank) => ({ kind, rank }));

describe('tier ladder', () => {
  it('accepts Double King on top with classes that never rise', () => {
    expect(() => assertTierLadder(ladder('double_king'))).not.toThrow();
    expect(() =>
      assertTierLadder(ladder('double_king', 'suite', 'deluxe', 'deluxe')),
    ).not.toThrow();
    expect(() => assertTierLadder(ladder('double_king', 'standard', 'standard'))).not.toThrow();
  });

  it('refuses a ladder without Double King on top, two of them, gaps, or a class that rises', () => {
    for (const tiers of [
      ladder('suite', 'double_king'),
      ladder('double_king', 'double_king'),
      [
        { kind: 'double_king' as const, rank: 0 },
        { kind: 'standard' as const, rank: 2 },
      ],
      ladder('double_king', 'deluxe', 'suite'),
      ladder(),
    ]) {
      expect(() => assertTierLadder(tiers)).toThrow(HotelError);
    }
  });

  it('orders classes for a minimum-tier filter', () => {
    expect(tierKindAtLeast('double_king', 'suite')).toBe(true);
    expect(tierKindAtLeast('suite', 'suite')).toBe(true);
    expect(tierKindAtLeast('deluxe', 'suite')).toBe(false);
    expect(tierKindAtLeast('standard', 'standard')).toBe(true);
  });
});
