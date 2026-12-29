import { HotelError } from './errors.ts';
import { TIER_KINDS, type TierKind } from './types.ts';

export interface TierRank {
  kind: TierKind;
  rank: number;
}

/** 0 for double_king, rising as the class gets lower. */
export function tierKindOrder(kind: TierKind): number {
  return TIER_KINDS.indexOf(kind);
}

/** True when `kind` is `min` or a better class (search's minTier). */
export function tierKindAtLeast(kind: TierKind, min: TierKind): boolean {
  return tierKindOrder(kind) <= tierKindOrder(min);
}

/**
 * A property's tiers are ranked 0..n-1 with exactly one Double King tier, at rank 0 (the top), and a
 * tier's class never rises as its rank goes down (a suite never ranks below a deluxe room).
 */
export function assertTierLadder(tiers: readonly TierRank[]): void {
  const sorted = [...tiers].sort((a, b) => a.rank - b.rank);
  const contiguous = sorted.every((tier, index) => tier.rank === index);
  const doubleKings = tiers.filter((tier) => tier.kind === 'double_king');
  const monotone = sorted.every(
    (tier, index) =>
      index === 0 ||
      tierKindOrder(tier.kind) >= tierKindOrder(sorted[index - 1]?.kind ?? tier.kind),
  );
  if (!contiguous || doubleKings.length !== 1 || doubleKings[0]?.rank !== 0 || !monotone) {
    throw new HotelError(
      'TIER_LADDER_INVALID',
      'Double King must be the single top tier (rank 0) and classes must not rise as rank goes down',
      { tiers: tiers.map(({ kind, rank }) => ({ kind, rank })) },
    );
  }
}
