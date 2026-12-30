import { validateCancellationRules } from '../cancellation/policy.ts';
import { assertTierLadder } from '../core/tiers.ts';
import type {
  CancellationRule,
  FeeKind,
  IsoDate,
  LocalizedText,
  LocalTime,
  TierKind,
} from '../core/types.ts';
import { eachNight } from '../dates/calendar.ts';
import type { HotelQueryable } from '../db/client.ts';
import { fixtureId } from './ids.ts';

/** The same words in every locale, for tests that do not care about translation. */
export function sameText(text: string): LocalizedText {
  return { en: text, ja: text, zhCN: text, zhTW: text, ko: text };
}

/** A region or area: its URL code and its name in every locale. */
export interface PlaceFixture {
  code: string;
  name: LocalizedText;
  sortOrder: number;
}

export interface TierFixture {
  id: string;
  kind: TierKind;
  rank: number;
  code: string;
  name: LocalizedText;
}

export interface BedMix {
  kingBeds: number;
  queenBeds: number;
  doubleBeds: number;
  singleBeds: number;
  sofaBeds: number;
}

export interface RoomTypeFixture extends BedMix {
  id: string;
  tierId: string;
  code: string;
  name: LocalizedText;
  description: LocalizedText;
  maxGuests: number;
  sizeSqm: number;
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
  region: PlaceFixture;
  area: PlaceFixture;
  property: {
    id: string;
    slug: string;
    name: LocalizedText;
    tagline: LocalizedText;
    description: LocalizedText;
    /** region.code */
    region: string;
    /** area.code */
    area: string;
    postalCode: string;
    prefecture: string;
    municipality: string;
    streetAddress: string;
    building: string | null;
    romanizedAddress: string;
    latitude: number;
    longitude: number;
    checkInTime: LocalTime;
    checkOutTime: LocalTime;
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

/** A region or area by code (its name is the code, capitalized, in every locale) or in full. */
export type PlaceOption = string | { code: string; name: LocalizedText; sortOrder?: number };

/** One step of a ladder: its code, its cross-property class ('standard' by default) and its name. */
export interface TierOption {
  code: string;
  kind?: TierKind;
  /** The name guests see; the code in every locale by default. */
  name?: LocalizedText;
}

export interface RoomTypeOverride extends Partial<BedMix> {
  name?: LocalizedText;
  description?: LocalizedText;
  maxGuests?: number;
  sizeSqm?: number;
  /** The flexible plan's rate; the non-refundable plan is 90% of it. Tax-exclusive. */
  nightlyRateYen?: number;
}

export interface PropertyFixtureOptions {
  /** Distinguishes properties; every id is derived from it. 1 to 999. */
  n?: number;
  slug?: string;
  region?: PlaceOption;
  area?: PlaceOption;
  /**
   * The property's ladder, top first: a code (class 'standard') or a code with its class and name.
   * By default a 'Suite' (class suite) over a standard twin.
   */
  tiers?: Array<string | TierOption>;
  /** The top tier's plan rate; each tier below steps down by 4,000 yen. Tax-exclusive. */
  nightlyRateYen?: number;
  rules?: CancellationRule[];
  /** Replaces generated property fields: names, address, location, check-in and check-out times. */
  property?: Partial<Omit<PropertyFixture['property'], 'id' | 'slug' | 'region' | 'area'>>;
  /** Per tier code: that tier's room type, beds included (two double beds unless given). */
  roomTypes?: Readonly<Record<string, RoomTypeOverride>>;
}

function place(option: PlaceOption | undefined, fallback: string): PlaceFixture {
  if (option !== undefined && typeof option !== 'string') {
    return { code: option.code, name: option.name, sortOrder: option.sortOrder ?? 0 };
  }
  const code = option ?? fallback;
  return { code, name: sameText(code.charAt(0).toUpperCase() + code.slice(1)), sortOrder: 0 };
}

const DEFAULT_TIERS: TierOption[] = [
  { code: 'suite', kind: 'suite', name: sameText('Suite') },
  { code: 'standard_twin' },
];

// The same beds in every tier: no bed mix belongs to a tier.
const DEFAULT_BEDS: BedMix = {
  kingBeds: 0,
  queenBeds: 0,
  doubleBeds: 2,
  singleBeds: 0,
  sofaBeds: 0,
};

/** Pure, deterministic data for one property: its ladder, one room type per tier, a flexible and a non-refundable plan per room. */
export function buildPropertyFixture(options: PropertyFixtureOptions = {}): PropertyFixture {
  const n = options.n ?? 1;
  const slug = options.slug ?? `test-property-${n}`;
  const baseRate = options.nightlyRateYen ?? 30_000;
  const region = place(options.region, 'okinawa');
  const area = place(options.area, 'chatan');
  const ladder = (options.tiers ?? DEFAULT_TIERS).map((tier) =>
    typeof tier === 'string' ? { code: tier } : tier,
  );
  const sub = (index: number) => n * 1000 + index;
  const tiers: TierFixture[] = ladder.map(({ code, kind, name }, rank) => ({
    id: fixtureId('tier', sub(rank)),
    kind: kind ?? 'standard',
    rank,
    code,
    name: name ?? sameText(code),
  }));
  const overrides = tiers.map((tier) => options.roomTypes?.[tier.code] ?? {});
  const roomTypes: RoomTypeFixture[] = tiers.map((tier, index) => {
    const top = tier.rank === 0;
    const { nightlyRateYen: _rate, ...override } = overrides[index] ?? {};
    return {
      id: fixtureId('roomType', sub(index)),
      tierId: tier.id,
      code: `${tier.code}_room`,
      name: sameText(`${tier.code} room`),
      description: sameText(`${tier.code} room description`),
      maxGuests: top ? 4 : 2,
      sizeSqm: top ? 70 : 35,
      ...DEFAULT_BEDS,
      ...override,
    };
  });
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
    const rate = overrides[index]?.nightlyRateYen ?? Math.max(1_000, baseRate - index * 4_000);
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
    region,
    area,
    property: {
      id: fixtureId('property', n),
      slug,
      name: sameText(`Test Property ${n}`),
      tagline: sameText('A test stay'),
      description: sameText('A property built by the test fixtures.'),
      postalCode: '904-0000',
      prefecture: '沖縄県',
      municipality: '中頭郡北谷町',
      streetAddress: `テスト${n}-1-1`,
      building: null,
      romanizedAddress: `Test ${n}-1-1, Chatan, Nakagami District, Okinawa`,
      latitude: 26.31,
      longitude: 127.76,
      checkInTime: '15:00',
      checkOutTime: '11:00',
      ...options.property,
      region: region.code,
      area: area.code,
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

/**
 * Inserts a fixture with one statement per table. Its region and area are created when missing
 * (an existing one keeps its names). Pass a transaction to compose it with other writes. Throws
 * TIER_LADDER_INVALID and CANCELLATION_RULES_INVALID before any write.
 */
export async function insertPropertyFixture(
  db: HotelQueryable,
  fixture: PropertyFixture,
): Promise<void> {
  assertTierLadder(fixture.tiers);
  validateCancellationRules(fixture.policy.rules);
  const orm = db.orm.public;
  const propertyId = fixture.property.id;
  await orm.Region.createAndCount([fixture.region], { onConflict: 'skip' });
  await orm.Area.createAndCount([{ ...fixture.area, regionCode: fixture.region.code }], {
    onConflict: 'skip',
  });
  await orm.Property.create(fixture.property);
  await orm.RoomTier.createAndCount(fixture.tiers.map((tier) => ({ ...tier, propertyId })));
  await orm.RoomType.createAndCount(
    fixture.roomTypes.map((roomType) => ({ ...roomType, propertyId })),
  );
  await orm.CancellationPolicy.create({ ...fixture.policy, propertyId });
  await orm.RatePlan.createAndCount(fixture.ratePlans);
  if (fixture.fees.length > 0) {
    await orm.PropertyFee.createAndCount(fixture.fees.map((fee) => ({ ...fee, propertyId })));
  }
}

export interface InventoryRange {
  roomTypeId: string;
  from: IsoDate;
  /** Exclusive. */
  to: IsoDate;
  total: number;
  stopSell?: boolean;
}

const INVENTORY_BATCH = 1_000;

/**
 * Opens each range [from, to) for sale with `total` rooms a night, in multi-row inserts of up to
 * 1,000 nights. Fails on a night that already has a row. Returns the nights inserted.
 */
export async function insertInventory(
  db: HotelQueryable,
  ranges: InventoryRange | readonly InventoryRange[],
): Promise<number> {
  const rows = (Array.isArray(ranges) ? ranges : [ranges as InventoryRange]).flatMap((range) =>
    eachNight({ checkIn: range.from, checkOut: range.to }).map((date) => ({
      roomTypeId: range.roomTypeId,
      date,
      total: range.total,
      stopSell: range.stopSell ?? false,
    })),
  );
  let inserted = 0;
  for (let start = 0; start < rows.length; start += INVENTORY_BATCH) {
    inserted += await db.orm.public.InventoryDay.createAndCount(
      rows.slice(start, start + INVENTORY_BATCH),
    );
  }
  return inserted;
}
