import { validateCancellationRules } from '../cancellation/policy.ts';
import { validationError } from '../core/errors.ts';
import { isCurrencyCode } from '../core/money.ts';
import { assertTierLadder } from '../core/tiers.ts';
import type {
  CancellationRule,
  CurrencyCode,
  FeeKind,
  IsoDate,
  LocalizedText,
  LocalTime,
  TaxRounding,
  TierKind,
  TimeZone,
} from '../core/types.ts';
import { eachNight, parseTimeZone } from '../dates/calendar.ts';
import type { HotelQueryable } from '../db/client.ts';
import { fixtureId } from './ids.ts';

/**
 * Text for tests that do not care about translation: under "en" only, which every locale's
 * fallback chain reaches. Pass locales to repeat it under each.
 */
export function sameText(text: string, locales: readonly string[] = ['en']): LocalizedText {
  return Object.fromEntries(locales.map((locale) => [locale, text]));
}

/**
 * The fixtures' default zone when none is given: a fixed UTC+12 with no daylight saving and no
 * country, chosen only so the local date runs ahead of the UTC date for half of each day (at
 * FIXED_NOW it is already the 25th there and still the 24th in UTC), which catches code that
 * reads a date in UTC by mistake. 15:00 local is 03:00Z. Pass timezone for any other.
 */
export const FIXTURE_TIME_ZONE = 'Etc/GMT-12';
/** The fixtures' default currency (two minor-unit digits): amounts are cents. */
export const FIXTURE_CURRENCY = 'USD';

/** A region or area: its URL code and its name. */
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
  nightlyRate: number;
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
    countryCode: string;
    postalCode: string | null;
    administrativeArea: string | null;
    locality: string | null;
    addressLine1: string;
    addressLine2: string | null;
    addressForms: LocalizedText | null;
    latitude: number;
    longitude: number;
    timezone: TimeZone;
    checkInTime: LocalTime;
    checkOutTime: LocalTime;
    currency: CurrencyCode;
    taxName: LocalizedText;
    taxBasisPoints: number;
    pricesIncludeTax: boolean;
    taxRounding: TaxRounding;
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
    amount: number;
    taxable: boolean;
  }>;
}

/** A region or area by code (its name is the code's words, capitalized) or in full. */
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
  /**
   * The flexible plan's rate; the non-refundable plan is 90% of it. As the property enters prices.
   */
  nightlyRate?: number;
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
  /** The top tier's plan rate; each tier below steps down by 4,000 minor units. */
  nightlyRate?: number;
  rules?: CancellationRule[];
  /**
   * Replaces generated property fields: names, address, location, zone (FIXTURE_TIME_ZONE by
   * default), check-in and check-out times, currency (FIXTURE_CURRENCY) and tax (an arbitrary 10%
   * added on top, half rounded up, named "Tax").
   */
  property?: Partial<Omit<PropertyFixture['property'], 'id' | 'slug' | 'region' | 'area'>>;
  /** Per tier code: that tier's room type, beds included (two double beds unless given). */
  roomTypes?: Readonly<Record<string, RoomTypeOverride>>;
}

function place(option: PlaceOption | undefined, fallback: string): PlaceFixture {
  if (option !== undefined && typeof option !== 'string') {
    return { code: option.code, name: option.name, sortOrder: option.sortOrder ?? 0 };
  }
  const code = option ?? fallback;
  const words = code.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return { code, name: sameText(words.join(' ')), sortOrder: 0 };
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
  const baseRate = options.nightlyRate ?? 30_000;
  const region = place(options.region, 'example-coast');
  const area = place(options.area, 'example-bay');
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
    const { nightlyRate: _rate, ...override } = overrides[index] ?? {};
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
    const rate = overrides[index]?.nightlyRate ?? Math.max(1_000, baseRate - index * 4_000);
    return [
      {
        id: fixtureId('ratePlan', sub(index * 2)),
        roomTypeId: roomType.id,
        code: 'flex',
        name: sameText('Flexible'),
        refundable: true,
        cancellationPolicyId: policy.id,
        nightlyRate: rate,
      },
      {
        id: fixtureId('ratePlan', sub(index * 2 + 1)),
        roomTypeId: roomType.id,
        code: 'nonref',
        name: sameText('Non-refundable'),
        refundable: false,
        cancellationPolicyId: null,
        nightlyRate: Math.floor((rate * 9) / 10),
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
      countryCode: 'US',
      postalCode: '00000',
      administrativeArea: 'Example State',
      locality: 'Example Bay',
      addressLine1: `${n} Example Street`,
      addressLine2: null,
      addressForms: null,
      latitude: 10.5,
      longitude: 20.5,
      timezone: FIXTURE_TIME_ZONE,
      checkInTime: '15:00',
      checkOutTime: '11:00',
      currency: FIXTURE_CURRENCY,
      taxName: sameText('Tax'),
      taxBasisPoints: 1000,
      pricesIncludeTax: false,
      taxRounding: 'half_up',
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
        amount: 3_000,
        taxable: true,
      },
    ],
  };
}

/**
 * Inserts a fixture with one statement per table. Its region and area are created when missing
 * (an existing one keeps its names). Pass a transaction to compose it with other writes. Throws
 * TIER_LADDER_INVALID, CANCELLATION_RULES_INVALID and VALIDATION_FAILED (an unknown time zone or
 * currency) before any write.
 */
export async function insertPropertyFixture(
  db: HotelQueryable,
  fixture: PropertyFixture,
): Promise<void> {
  assertTierLadder(fixture.tiers);
  validateCancellationRules(fixture.policy.rules);
  const timezone = parseTimeZone(fixture.property.timezone, 'property.timezone');
  if (!isCurrencyCode(fixture.property.currency)) {
    throw validationError([{ path: 'property.currency', code: 'VALIDATION_FAILED' }]);
  }
  const orm = db.orm.public;
  const propertyId = fixture.property.id;
  await orm.Region.createAndCount([fixture.region], { onConflict: 'skip' });
  await orm.Area.createAndCount([{ ...fixture.area, regionCode: fixture.region.code }], {
    onConflict: 'skip',
  });
  await orm.Property.create({ ...fixture.property, timezone });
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
