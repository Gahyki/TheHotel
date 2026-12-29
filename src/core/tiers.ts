import { HotelError } from './errors.ts';
import type { TierKind } from './types.ts';

export interface TierRank {
  kind: TierKind;
  rank: number;
}

/** A property's tiers must be ranked 0..n-1 with exactly one Double King tier, at rank 0 (the top). */
export function assertTierLadder(tiers: readonly TierRank[]): void {
  const ranks = tiers.map((tier) => tier.rank).sort((a, b) => a - b);
  const contiguous = ranks.every((rank, index) => rank === index);
  const doubleKings = tiers.filter((tier) => tier.kind === 'double_king');
  const top = doubleKings[0];
  if (!contiguous || doubleKings.length !== 1 || top?.rank !== 0) {
    throw new HotelError(
      'TIER_LADDER_INVALID',
      'Double King must be the single top tier (rank 0)',
      {
        tiers: tiers.map(({ kind, rank }) => ({ kind, rank })),
      },
    );
  }
}
