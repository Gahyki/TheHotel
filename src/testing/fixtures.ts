import { assertTierLadder } from '../core/tiers.ts';
import type { CancellationRule, FeeKind, IsoDate, LocalizedText, TierKind } from '../core/types.ts';
import { eachNight } from '../dates/calendar.ts';
import type { HotelQueryable } from '../db/client.ts';
import { fixtureId } from './ids.ts';

/** The same words in every locale, for tests that do not care about translation. */
export function sameText(text: string): LocalizedText {
  return { en: text, ja: text, zhCN: text, zhTW: text, ko: text };
}

export interface TierFixture {
  id: string;
  kind: TierKind;
  rank: number;
  code: string;
  name: LocalizedText;
}

export interface RoomTypeFixture {
  id: string;
  tierId: string;
  tierKind: TierKind;
  code: string;
  name: LocalizedText;
  description: LocalizedText;
  maxGuests: number;
  sizeSqm: number;
  kingBeds: number;
  singleBeds: number;
}

export interface RatePlanFixture {
  id: string;
  roomTypeId: string;
  code: string;
  name: LocalizedText;
  refundable: boolean;
  cancellationPolicyId: string | null;
  nightlyRateYen: number;
}

export interface PropertyFixture {
  property: {
    id: string;
    slug: string;
    name: LocalizedText;
    tagline: LocalizedText;
    description: LocalizedText;
    region: string;
    area: string;
    postalCode: string;
    prefecture: string;
    municipality: string;
    streetAddress: string;
    building: string | null;
    romanizedAddress: string;
    latitude: number;
    longitude: number;
  };
  tiers: TierFixture[];
  roomTypes: RoomTypeFixture[];
  policy: { id: string; code: string; name: LocalizedText; rules: CancellationRule[] };
  ratePlans: RatePlanFixture[];
  fees: Array<{
    id: string;
    code: string;
    name: LocalizedText;
    kind: FeeKind;
    amountYen: number;
    taxable: boolean;
  }>;
}

export interface PropertyFixtureOptions {
  /** Distinguishes properties; every id is derived from it. 1 to 999. */
  n?: number;
  slug?: string;
  region?: string;
  area?: string;
  /** Tiers below Double King, best first: a code (class 'standard') or a code with its class. */
  lowerTiers?: Array<string | { code: string; kind: Exclude<TierKind, 'double_king'> }>;
  /** Double King plan rate; lower tiers step down by 4,000 yen each. Tax-exclusive. */
  nightlyRateYen?: number;
  rules?: CancellationRule[];
}

/** Pure, deterministic data for one property: Double King on top, a flexible and a non-refundable plan per room. */
export function buildPropertyFixture(options: PropertyFixtureOptions = {}): PropertyFixture {
  const n = options.n ?? 1;
  const slug = options.slug ?? `test-property-${n}`;
  const baseRate = options.nightlyRateYen ?? 30_000;
  const lower = (options.lowerTiers ?? ['standard_twin']).map((tier) =>
    typeof tier === 'string' ? { code: tier, kind: 'standard' as const } : tier,
  );
  const ladder: Array<{ code: string; kind: TierKind }> = [
    { code: 'double_king', kind: 'double_king' },
    ...lower,
  ];
  const sub = (index: number) => n * 1000 + index;
  const tiers: TierFixture[] = ladder.map(({ code, kind }, rank) => ({
    id: fixtureId('tier', sub(rank)),
    kind,
    rank,
    code,
    name: sameText(rank === 0 ? 'Double King' : code),
  }));
  const roomTypes: RoomTypeFixture[] = tiers.map((tier, index) => ({
    id: fixtureId('roomType', sub(index)),
    tierId: tier.id,
    tierKind: tier.kind,
    code: `${tier.code}_room`,
    name: sameText(`${tier.code} room`),
    description: sameText(`${tier.code} room description`),
    maxGuests: tier.kind === 'double_king' ? 4 : 2,
    sizeSqm: tier.kind === 'double_king' ? 70 : 35,
    kingBeds: tier.kind === 'double_king' ? 2 : 0,
    singleBeds: tier.kind === 'double_king' ? 0 : 2,
  }));
  const policy = {
    id: fixtureId('policy', sub(0)),
    code: 'flex48',
    name: sameText('Free cancellation until 48 hours before check-in'),
    rules: options.rules ?? [
      { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
      { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
    ],
  };
  const ratePlans: RatePlanFixture[] = roomTypes.flatMap((roomType, index) => {
    const rate = Math.max(1_000, baseRate - index * 4_000);
    return [
      {
        id: fixtureId('ratePlan', sub(index * 2)),
        roomTypeId: roomType.id,
        code: 'flex',
        name: sameText('Flexible'),
        refundable: true,
        cancellationPolicyId: policy.id,
        nightlyRateYen: rate,
      },
      {
        id: fixtureId('ratePlan', sub(index * 2 + 1)),
        roomTypeId: roomType.id,
        code: 'nonref',
        name: sameText('Non-refundable'),
        refundable: false,
        cancellationPolicyId: null,
        nightlyRateYen: Math.floor((rate * 9) / 10),
      },
    ];
  });
  return {
    property: {
      id: fixtureId('property', n),
      slug,
      name: sameText(`Test Property ${n}`),
      tagline: sameText('A test stay'),
      description: sameText('A property built by the test fixtures.'),
      region: options.region ?? 'okinawa',
      area: options.area ?? 'chatan',
      postalCode: '904-0000',
      prefecture: '沖縄県',
      municipality: '中頭郡北谷町',
      streetAddress: `テスト${n}-1-1`,
      building: null,
      romanizedAddress: `Test ${n}-1-1, Chatan, Nakagami District, Okinawa`,
      latitude: 26.31,
      longitude: 127.76,
    },
    tiers,
    roomTypes,
    policy,
    ratePlans,
    fees: [
      {
        id: fixtureId('fee', sub(0)),
        code: 'cleaning',
        name: sameText('Cleaning fee'),
        kind: 'per_stay',
        amountYen: 3_000,
        taxable: true,
      },
    ],
  };
}

/** Inserts a fixture. Pass a transaction to compose it with other writes. */
export async function insertPropertyFixture(
  db: HotelQueryable,
  fixture: PropertyFixture,
): Promise<void> {
  assertTierLadder(fixture.tiers);
  const orm = db.orm.public;
  const propertyId = fixture.property.id;
  await orm.Property.create(fixture.property);
  for (const tier of fixture.tiers) {
    await orm.RoomTier.create({ ...tier, propertyId });
  }
  for (const roomType of fixture.roomTypes) {
    await orm.RoomType.create({ ...roomType, propertyId });
  }
  await orm.CancellationPolicy.create({ ...fixture.policy, propertyId });
  for (const ratePlan of fixture.ratePlans) {
    await orm.RatePlan.create(ratePlan);
  }
  for (const fee of fixture.fees) {
    await orm.PropertyFee.create({ ...fee, propertyId });
  }
}

/** Opens [from, to) for sale with `total` rooms a night. */
export async function insertInventory(
  db: HotelQueryable,
  input: { roomTypeId: string; from: IsoDate; to: IsoDate; total: number; stopSell?: boolean },
): Promise<void> {
  for (const date of eachNight({ checkIn: input.from, checkOut: input.to })) {
    await db.orm.public.InventoryDay.create({
      roomTypeId: input.roomTypeId,
      date,
      total: input.total,
      stopSell: input.stopSell ?? false,
    });
  }
}
