import { HotelError } from './errors.ts';
import { TIER_KINDS, type TierKind } from './types.ts';

export interface TierRank {
  kind: TierKind;
  rank: number;
}

/** A tier as search compares it: its property, its rank there (0 is the top) and its class. */
export interface TierPlace extends TierRank {
  propertyId: string;
}

/** 0 for the best class, rising as the class gets lower. */
export function tierKindOrder(kind: TierKind): number {
  return TIER_KINDS.indexOf(kind);
}

/** True when `kind` is `min` or a better class. */
export function tierKindAtLeast(kind: TierKind, min: TierKind): boolean {
  return tierKindOrder(kind) <= tierKindOrder(min);
}

/**
 * Search's minTier: true when `tier` is `min` or better. In min's property its ladder decides (min
 * and the tiers ranked above it); in any other property, the class (min's class or a better one).
 */
export function tierAtLeast(tier: TierPlace, min: TierPlace): boolean {
  return tier.propertyId === min.propertyId
    ? tier.rank <= min.rank
    : tierKindAtLeast(tier.kind, min.kind);
}

/**
 * A property's ladder: at least one tier, ranked 0..n-1 from the top, whatever the property names
 * them; a tier's class never rises as its rank goes down (a suite never ranks below a deluxe room).
 */
export function assertTierLadder(tiers: readonly TierRank[]): void {
  const sorted = [...tiers].sort((a, b) => a.rank - b.rank);
  const contiguous = sorted.every((tier, index) => tier.rank === index);
  const monotone = sorted.every(
    (tier, index) =>
      index === 0 ||
      tierKindOrder(tier.kind) >= tierKindOrder(sorted[index - 1]?.kind ?? tier.kind),
  );
  if (sorted.length === 0 || !contiguous || !monotone) {
    throw new HotelError(
      'TIER_LADDER_INVALID',
      'Tiers must be ranked 0, 1, 2, ... from the top, and a class must not rise as rank goes down',
      { tiers: tiers.map(({ kind, rank }) => ({ kind, rank })) },
    );
  }
}
