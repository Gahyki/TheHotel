import { buildPolicySnapshot } from '../cancellation/policy.ts';
import type { Clock } from '../core/clock.ts';
import { HotelError } from '../core/errors.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type {
  CancellationRule,
  FeeKind,
  IsoDate,
  LocalizedText,
  Occupancy,
  Stay,
} from '../core/types.ts';
import {
  addDays,
  compareIsoDates,
  localToInstant,
  nextLeapDay,
  todayInZone,
} from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { createI18n } from '../i18n/i18n.ts';
import { renderPolicyText } from '../i18n/policy-text.ts';
import type { PaymentMethod } from '../payments/port.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import { type BookingFixtureInput, insertBookingFixture } from './bookings.ts';
import {
  type AmenityFixture,
  insertAmenities,
  insertPropertyContent,
  type NearbyPlaceFixture,
  type PhotoFixture,
  type PropertyContentFixture,
  type RateDayFixture,
} from './content.ts';
import {
  buildPropertyFixture,
  type InventoryRange,
  insertInventory,
  insertPropertyFixture,
  type PlaceFixture,
  type PropertyFixture,
  type RoomTypeOverride,
  type TierOption,
} from './fixtures.ts';
import { fixtureId } from './ids.ts';
import { TEST_I18N } from './settings.ts';

// An invented demo for TheHotel's own end-to-end tests: three made-up properties in three zones and
// currencies (one adds tax on top, two include it), no real place, business or review.

export interface DemoSeedOptions {
  clock: Clock;
  /** The horizon the site runs with (settings.bookingHorizonDays); 540 by default. */
  bookingHorizonDays?: number;
}

/** A confirmed booking the seed writes with insertBookingFixture, priced when it is written. */
export interface DemoBooking extends Omit<BookingFixtureInput, 'quote' | 'policy' | 'occupancy'> {
  occupancy: Occupancy;
  paymentMethod: PaymentMethod;
}

export interface DemoSeed {
  /**
   * The latest of the properties' own todays (each in its zone): a check-in from it is not in the
   * past anywhere. Each property's own day is in todayByProperty.
   */
  today: IsoDate;
  /** Today in each property's zone, by property id; its inventory and dates start there. */
  todayByProperty: Readonly<Record<string, IsoDate>>;
  /**
   * nextLeapDay(today) when it is inside the horizon at every property, with stays across it
   * seeded; null when the next 29 February is further away than the horizon.
   */
  leapDay: IsoDate | null;
  properties: PropertyFixture[];
  amenities: AmenityFixture[];
  content: PropertyContentFixture[];
  /** Every room type from its property's today to past the horizon; one has stop-sell nights. */
  inventory: InventoryRange[];
  bookings: DemoBooking[];
  /** Room types whose every room is booked for the stay; one property is sold out entirely. */
  fullyBooked: Array<{ propertyId: string; roomTypeId: string; stay: Stay }>;
  /** A stay across leapDay with rooms left (one room of its kind is booked); null with leapDay. */
  leapStay: Stay | null;
}

const t = (en: string, ja: string): LocalizedText => ({ en, ja });

const AMENITIES: AmenityFixture[] = (
  [
    ['kitchen', 'kitchen', t('Full kitchen', 'キッチン')],
    ['washer', 'washer', t('Washer and dryer', '洗濯乾燥機')],
    ['balcony', 'balcony', t('Balcony', 'バルコニー')],
    ['parking', 'parking', t('Free parking', '無料駐車場')],
    ['wifi', 'wifi', t('Free Wi-Fi', '無料Wi-Fi')],
    ['sea_view', 'sea', t('Sea view', '海の眺め')],
  ] as const
).map(([code, icon, name], index) => ({
  id: fixtureId('amenity', index + 1),
  code,
  icon,
  name,
  sortOrder: index,
}));

const FLEXIBLE = t('Flexible', 'フレキシブル');
const NON_REFUNDABLE = t('Non-refundable', '返金不可');
const COAST: PlaceFixture = {
  code: 'example-coast',
  name: t('Example Coast', '見本海岸'),
  sortOrder: 0,
};
const HILLS: PlaceFixture = {
  code: 'example-hills',
  name: t('Example Hills', '見本丘陵'),
  sortOrder: 1,
};

interface RoomPlan extends RoomTypeOverride {
  name: LocalizedText;
  /** Rooms of this type per night. */
  total: number;
  amenityCodes: string[];
}

interface PropertyPlan {
  n: number;
  slug: string;
  region: PlaceFixture;
  area: PlaceFixture;
  property: NonNullable<Parameters<typeof buildPropertyFixture>[0]>['property'];
  /** The property's own ladder, top first. */
  tiers: TierOption[];
  /** By tier code; the top tier's rate steps down 4,000 minor units a tier unless given. */
  rooms: Record<string, RoomPlan>;
  nightlyRate: number;
  policy: { code: string; name: LocalizedText; rules: CancellationRule[] };
  fees: Array<{
    code: string;
    name: LocalizedText;
    kind: FeeKind;
    amount: number;
    taxable: boolean;
  }>;
  amenityCodes: string[];
  nearby: Array<Omit<NearbyPlaceFixture, 'id' | 'sortOrder'>>;
}

const PLANS: PropertyPlan[] = [
  {
    // Tax added on top, in a zone with daylight saving.
    n: 1,
    slug: 'example-bay-suites',
    region: COAST,
    area: { code: 'example-bay', name: t('Example Bay', '見本湾'), sortOrder: 0 },
    property: {
      name: t('Example Bay Suites', '見本湾スイーツ'),
      tagline: t('Suites by an invented bay', '架空の湾に建つスイート'),
      description: t(
        'A made-up building for tests: suites with kitchens near a beach that does not exist.',
        'テスト用の架空の建物です。',
      ),
      countryCode: 'US',
      postalCode: '00001',
      administrativeArea: 'Example State',
      locality: 'Example Bay',
      addressLine1: '1 Harbor Example Road',
      addressLine2: null,
      addressForms: null,
      latitude: 10.1,
      longitude: -20.2,
      timezone: 'America/New_York',
      currency: 'USD',
      taxName: t('Sales tax', '売上税'),
      taxBasisPoints: 875,
      pricesIncludeTax: false,
      taxRounding: 'half_up',
    },
    tiers: [
      { code: 'harbor_suite', kind: 'suite', name: t('Harbor Suite', 'ハーバースイート') },
      { code: 'bay_room', kind: 'deluxe', name: t('Bay Room', 'ベイルーム') },
      { code: 'garden_room', kind: 'standard', name: t('Garden Room', 'ガーデンルーム') },
    ],
    nightlyRate: 32_000,
    rooms: {
      harbor_suite: {
        name: t('Harbor Suite with kitchen', 'キッチン付きハーバースイート'),
        kingBeds: 1,
        doubleBeds: 1,
        sofaBeds: 1,
        maxGuests: 5,
        sizeSqm: 80,
        total: 2,
        amenityCodes: ['kitchen', 'balcony', 'sea_view'],
      },
      bay_room: {
        name: t('Bay Room', 'ベイルーム'),
        queenBeds: 1,
        doubleBeds: 0,
        maxGuests: 2,
        sizeSqm: 36,
        total: 4,
        amenityCodes: ['wifi'],
      },
      garden_room: {
        name: t('Garden Room', 'ガーデンルーム'),
        singleBeds: 2,
        doubleBeds: 0,
        maxGuests: 2,
        sizeSqm: 28,
        total: 6,
        amenityCodes: ['wifi'],
      },
    },
    policy: {
      code: 'flex48',
      name: t('Free cancellation until 48 hours before check-in', 'チェックイン48時間前まで無料'),
      rules: [
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
      ],
    },
    fees: [
      {
        code: 'resort',
        name: t('Resort fee', 'リゾート料金'),
        kind: 'per_night',
        amount: 2_500,
        taxable: true,
      },
      {
        code: 'occupancy_levy',
        name: t('Occupancy levy', '宿泊税'),
        kind: 'per_guest_night',
        amount: 350,
        taxable: false,
      },
    ],
    amenityCodes: ['kitchen', 'washer', 'parking', 'wifi'],
    nearby: [
      {
        code: 'example-beach',
        kind: 'beach',
        name: t('Example Beach', '見本ビーチ'),
        latitude: 10.11,
        longitude: -20.21,
        minutes: 6,
        mode: 'on_foot',
      },
      {
        code: 'corner-market',
        kind: 'supermarket',
        name: t('Corner Market', '角のマーケット'),
        latitude: 10.102,
        longitude: -20.199,
        minutes: 4,
        mode: 'on_foot',
      },
    ],
  },
  {
    // Tax included in the prices, in a zone with daylight saving, a deluxe-class top tier.
    n: 2,
    slug: 'example-fells-lodge',
    region: HILLS,
    area: { code: 'example-fells', name: t('Example Fells', '見本高原'), sortOrder: 0 },
    property: {
      name: t('Example Fells Lodge', '見本高原ロッジ'),
      tagline: t('A lodge in invented hills', '架空の丘のロッジ'),
      description: t('A made-up lodge for tests.', 'テスト用の架空のロッジです。'),
      countryCode: 'GB',
      postalCode: 'EX1 1AA',
      administrativeArea: null,
      locality: 'Example Fells',
      addressLine1: '2 Example Lane',
      addressLine2: 'The Old Barn',
      addressForms: null,
      latitude: 50.5,
      longitude: -1.5,
      timezone: 'Europe/London',
      checkInTime: '16:00',
      checkOutTime: '10:00',
      currency: 'GBP',
      taxName: t('VAT', '付加価値税'),
      taxBasisPoints: 2000,
      pricesIncludeTax: true,
      taxRounding: 'half_up',
    },
    tiers: [
      { code: 'loft_studio', kind: 'deluxe', name: t('Loft Studio', 'ロフトスタジオ') },
      { code: 'snug_room', kind: 'standard', name: t('Snug Room', 'スナッグルーム') },
    ],
    nightlyRate: 18_000,
    rooms: {
      loft_studio: {
        name: t('Loft Studio', 'ロフトスタジオ'),
        doubleBeds: 1,
        sofaBeds: 1,
        maxGuests: 3,
        sizeSqm: 40,
        total: 3,
        amenityCodes: ['kitchen'],
      },
      snug_room: {
        name: t('Snug Room', 'スナッグルーム'),
        doubleBeds: 1,
        maxGuests: 2,
        sizeSqm: 20,
        total: 4,
        amenityCodes: [],
      },
    },
    policy: {
      code: 'flex7d',
      name: t('Free cancellation until 7 days before check-in', 'チェックイン7日前まで無料'),
      rules: [{ hoursBeforeCheckIn: 168, chargeBasisPoints: 0 }],
    },
    fees: [
      {
        code: 'cleaning',
        name: t('Cleaning fee', '清掃料'),
        kind: 'per_stay',
        amount: 4_000,
        taxable: true,
      },
    ],
    amenityCodes: ['parking', 'wifi'],
    nearby: [
      {
        code: 'example-trail',
        kind: 'trail',
        name: t('Example Trail', '見本トレイル'),
        latitude: 50.51,
        longitude: -1.51,
        minutes: 10,
        mode: 'on_foot',
      },
    ],
  },
  {
    // Tax included, a currency without minor units; sold out entirely for two nights.
    n: 3,
    slug: 'example-isle-villas',
    region: COAST,
    area: { code: 'example-isle', name: t('Example Isle', '見本島'), sortOrder: 1 },
    property: {
      name: t('Example Isle Villas', '見本島ヴィラ'),
      tagline: t('Villas on an invented island', '架空の島のヴィラ'),
      description: t('Made-up villas for tests.', 'テスト用の架空のヴィラです。'),
      countryCode: 'JP',
      postalCode: '000-0000',
      administrativeArea: '見本県',
      locality: '見本島',
      addressLine1: '見本1-2-3',
      addressLine2: null,
      addressForms: { en: '1-2-3 Mihon, Example Isle, Example Prefecture 000-0000' },
      latitude: 27.9,
      longitude: 143.1,
      timezone: 'Asia/Tokyo',
      currency: 'JPY',
      taxName: t('Tax', '税'),
      taxBasisPoints: 1000,
      pricesIncludeTax: true,
      taxRounding: 'floor',
    },
    tiers: [
      { code: 'lagoon_villa', kind: 'suite', name: t('Lagoon Villa', 'ラグーンヴィラ') },
      { code: 'twin_room', kind: 'standard', name: t('Twin Room', 'ツインルーム') },
    ],
    nightlyRate: 38_000,
    rooms: {
      lagoon_villa: {
        name: t('Lagoon Villa', 'ラグーンヴィラ'),
        doubleBeds: 2,
        maxGuests: 4,
        sizeSqm: 90,
        total: 1,
        amenityCodes: ['kitchen', 'sea_view'],
      },
      twin_room: {
        name: t('Twin Room', 'ツインルーム'),
        singleBeds: 2,
        doubleBeds: 0,
        maxGuests: 2,
        sizeSqm: 30,
        total: 2,
        amenityCodes: [],
      },
    },
    policy: {
      code: 'flex14d',
      name: t('Free cancellation until 14 days before check-in', 'チェックイン14日前まで無料'),
      rules: [{ hoursBeforeCheckIn: 336, chargeBasisPoints: 0 }],
    },
    fees: [],
    amenityCodes: ['wifi'],
    nearby: [],
  },
];

const GUESTS: Record<string, BookingFixtureInput['guest']> = {
  lin: {
    email: 'lin.meiling@example.com',
    givenName: '美玲',
    familyName: '林',
    givenNameLatin: 'Meiling',
    familyNameLatin: 'Lin',
    phoneE164: '+886912345678',
    phoneCountry: 'TW',
    locale: 'zh-TW',
  },
  kim: {
    email: 'minjun.kim@example.com',
    givenName: '민준',
    familyName: '김',
    givenNameLatin: 'Minjun',
    familyNameLatin: 'Kim',
    phoneE164: '+821012345678',
    phoneCountry: 'KR',
    locale: 'ko',
  },
  wang: {
    email: 'wang.xiaoming@example.com',
    givenName: '小明',
    familyName: '王',
    givenNameLatin: 'Xiaoming',
    familyNameLatin: 'Wang',
    phoneE164: '+8613800138000',
    phoneCountry: 'CN',
    locale: 'zh-CN',
  },
  yamada: {
    email: 'hanako.yamada@example.com',
    givenName: '花子',
    familyName: '山田',
    givenNameLatin: 'Hanako',
    familyNameLatin: 'Yamada',
    phoneE164: '+819012345678',
    phoneCountry: 'JP',
    locale: 'ja',
  },
  wilson: {
    email: 'emma.wilson@example.com',
    givenName: 'Emma',
    familyName: 'Wilson',
    givenNameLatin: 'Emma',
    familyNameLatin: 'Wilson',
    phoneE164: '+14155550123',
    phoneCountry: 'US',
    locale: 'en',
  },
};

function buildProperty(plan: PropertyPlan): PropertyFixture {
  const base = buildPropertyFixture({
    n: plan.n,
    slug: plan.slug,
    region: plan.region,
    area: plan.area,
    tiers: plan.tiers,
    nightlyRate: plan.nightlyRate,
    rules: plan.policy.rules,
    property: plan.property,
    roomTypes: Object.fromEntries(
      Object.entries(plan.rooms).map(([tier, { total: _t, amenityCodes: _a, ...room }]) => [
        tier,
        { description: room.name, ...room },
      ]),
    ),
  });
  return {
    ...base,
    policy: { ...base.policy, code: plan.policy.code, name: plan.policy.name },
    ratePlans: base.ratePlans.map((ratePlan) => ({
      ...ratePlan,
      name: ratePlan.refundable ? FLEXIBLE : NON_REFUNDABLE,
    })),
    fees: plan.fees.map((fee, index) => ({ id: fixtureId('fee', plan.n * 1000 + index), ...fee })),
  };
}

interface Booked {
  n: number;
  plan: number;
  tier: string;
  refundable: boolean;
  /** Days from the property's own today, and nights; or a fixed stay. */
  stay: Stay | { from: number; nights: number };
  occupancy: Occupancy;
  guest: keyof typeof GUESTS;
  method: PaymentMethod;
  /** Before the clock's now. */
  confirmedHoursAgo: number;
}

/**
 * Deterministic demo data relative to each property's own today: three invented properties in
 * America/New_York (USD, tax on top), Europe/London (GBP, VAT included) and Asia/Tokyo (JPY, tax
 * included), each with its own tier ladder and top tier, in two regions, with amenities, photo
 * metadata, nearby places, SAMPLE reviews, inventory that includes same-day rooms, fully booked
 * nights and stays across the next 29 February inside the booking horizon. Built only from the
 * /testing fixture builders and inserters, which a site's own seed uses the same way.
 */
export function buildDemoSeed(options: DemoSeedOptions): DemoSeed {
  const now = options.clock.now();
  const horizon = options.bookingHorizonDays ?? DEFAULT_SETTINGS.bookingHorizonDays;
  const properties = PLANS.map(buildProperty);
  const todays = properties.map((fixture) => todayInZone(now, fixture.property.timezone));
  const today = [...todays].sort(compareIsoDates).at(-1) as IsoDate;
  const earliest = [...todays].sort(compareIsoDates)[0] as IsoDate;
  const todayOf = (planIndex: number) => todays[planIndex] as IsoDate;
  const nextLeap = nextLeapDay(today);
  const leapDay = compareIsoDates(nextLeap, addDays(earliest, horizon)) <= 0 ? nextLeap : null;
  const leapStay: Stay | null = leapDay
    ? {
        checkIn: compareIsoDates(addDays(leapDay, -1), today) < 0 ? today : addDays(leapDay, -1),
        checkOut: addDays(leapDay, 1),
      }
    : null;
  const roomOf = (planIndex: number, tier: string) => {
    const fixture = properties[planIndex] as PropertyFixture;
    const tierId = fixture.tiers.find((entry) => entry.code === tier)?.id;
    const roomType = fixture.roomTypes.find((entry) => entry.tierId === tierId);
    if (!roomType) throw new Error(`no room type for ${tier}`);
    return { fixture, roomType };
  };
  const ratePlanOf = (planIndex: number, tier: string, refundable: boolean) => {
    const { fixture, roomType } = roomOf(planIndex, tier);
    const ratePlan = fixture.ratePlans.find(
      (entry) => entry.roomTypeId === roomType.id && entry.refundable === refundable,
    );
    if (!ratePlan) throw new Error(`no rate plan for ${tier}`);
    return ratePlan;
  };

  const inventory: InventoryRange[] = PLANS.flatMap((plan, planIndex) => {
    const day = (offset: number) => addDays(todayOf(planIndex), offset);
    // Inventory runs past the last check-in date by a maximum stay.
    const end = day(horizon + DEFAULT_SETTINGS.maxStayNights + 1);
    return Object.entries(plan.rooms).flatMap(([tier, room]): InventoryRange[] => {
      const { roomType } = roomOf(planIndex, tier);
      if (planIndex === 1 && tier === 'snug_room') {
        // Closed for upkeep for three nights a month out.
        return [
          { roomTypeId: roomType.id, from: day(0), to: day(30), total: room.total },
          {
            roomTypeId: roomType.id,
            from: day(30),
            to: day(33),
            total: room.total,
            stopSell: true,
          },
          { roomTypeId: roomType.id, from: day(33), to: end, total: room.total },
        ];
      }
      return [{ roomTypeId: roomType.id, from: day(0), to: end, total: room.total }];
    });
  });

  const content: PropertyContentFixture[] = PLANS.map((plan, planIndex) => {
    const fixture = properties[planIndex] as PropertyFixture;
    const day = (offset: number) => addDays(todayOf(planIndex), offset);
    const photo = (index: number, alt: LocalizedText, roomTypeId?: string): PhotoFixture => ({
      id: fixtureId('photo', plan.n * 100 + index),
      ...(roomTypeId ? { roomTypeId } : {}),
      src: `/demo/photos/${plan.slug}/${index}.jpg`,
      width: 1600,
      height: 1067,
      alt,
      sortOrder: index,
    });
    const roomEntries = Object.entries(plan.rooms).map(([tier, room]) => ({
      roomType: roomOf(planIndex, tier).roomType,
      room,
    }));
    const rateDays: RateDayFixture[] = [];
    if (planIndex === 0) {
      const flexTop = ratePlanOf(0, 'harbor_suite', true);
      rateDays.push({ ratePlanId: flexTop.id, date: day(14), nightlyRate: 46_000 });
      if (leapDay && compareIsoDates(leapDay, day(14)) !== 0) {
        rateDays.push({ ratePlanId: flexTop.id, date: leapDay, nightlyRate: 52_000 });
      }
    }
    return {
      propertyId: fixture.property.id,
      amenityCodes: plan.amenityCodes,
      roomTypeAmenityCodes: Object.fromEntries(
        roomEntries.map(({ roomType, room }) => [roomType.id, room.amenityCodes]),
      ),
      photos: [
        photo(0, t(`Outside ${plan.slug} (placeholder)`, '外観(仮の写真)')),
        ...roomEntries.map(({ roomType, room }, index) =>
          photo(50 + index, room.name, roomType.id),
        ),
      ],
      reviews: [9, 8].map((rating, index) => ({
        id: fixtureId('review', plan.n * 100 + index),
        source: 'sample' as const,
        rating,
        locale: index === 0 ? 'en' : 'ja',
        title: index === 0 ? 'Sample review' : 'サンプルレビュー',
        body:
          index === 0
            ? 'Sample text: replace with real, verified reviews before going live.'
            : 'サンプルの文章です。公開前に実際の確認済みレビューに置き換えてください。',
        bodyTranslations:
          index === 0 ? null : { en: 'Sample text: replace with real, verified reviews.' },
        authorDisplayName: index === 0 ? 'Sample guest' : 'サンプル',
        authorCountry: null,
        stayedOn: day(-(17 + index * 9)),
        publishedAt: localToInstant(day(-(12 + index * 9)), '12:00', fixture.property.timezone),
      })),
      nearby: plan.nearby.map((place, index) => ({
        ...place,
        id: fixtureId('nearby', plan.n * 100 + index),
        sortOrder: index,
      })),
      rateDays,
    };
  });

  const booked: Booked[] = [
    // The first property's two Harbor Suites, both taken for three nights.
    {
      n: 1,
      plan: 0,
      tier: 'harbor_suite',
      refundable: true,
      stay: { from: 10, nights: 3 },
      occupancy: { adults: 4, children: 1, rooms: 1 },
      guest: 'lin',
      method: 'card',
      confirmedHoursAgo: 24 * 20,
    },
    {
      n: 2,
      plan: 0,
      tier: 'harbor_suite',
      refundable: false,
      stay: { from: 10, nights: 3 },
      occupancy: { adults: 2, children: 2, rooms: 1 },
      guest: 'kim',
      method: 'qr_wallet',
      confirmedHoursAgo: 24 * 12,
    },
    // The third property sold out: every room of every type for two nights.
    {
      n: 3,
      plan: 2,
      tier: 'lagoon_villa',
      refundable: true,
      stay: { from: 20, nights: 2 },
      occupancy: { adults: 4, children: 0, rooms: 1 },
      guest: 'wang',
      method: 'qr_wallet',
      confirmedHoursAgo: 24 * 9,
    },
    {
      n: 4,
      plan: 2,
      tier: 'twin_room',
      refundable: false,
      stay: { from: 20, nights: 2 },
      occupancy: { adults: 4, children: 0, rooms: 2 },
      guest: 'yamada',
      method: 'card',
      confirmedHoursAgo: 24 * 7,
    },
    // A guest arriving today (the second property's today).
    {
      n: 5,
      plan: 1,
      tier: 'snug_room',
      refundable: true,
      stay: { from: 0, nights: 2 },
      occupancy: { adults: 2, children: 0, rooms: 1 },
      guest: 'wilson',
      method: 'card',
      confirmedHoursAgo: 3,
    },
  ];
  if (leapStay) {
    booked.push({
      n: 6,
      plan: 0,
      tier: 'bay_room',
      refundable: true,
      stay: leapStay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
      guest: 'yamada',
      method: 'card',
      confirmedHoursAgo: 24 * 30,
    });
  }
  const stayOf = (entry: Pick<Booked, 'plan' | 'stay'>): Stay => {
    if ('checkIn' in entry.stay) return entry.stay;
    const from = addDays(todayOf(entry.plan), entry.stay.from);
    return { checkIn: from, checkOut: addDays(from, entry.stay.nights) };
  };
  const bookings: DemoBooking[] = booked.map((entry) => {
    const { fixture, roomType } = roomOf(entry.plan, entry.tier);
    return {
      n: entry.n,
      propertyId: fixture.property.id,
      roomTypeId: roomType.id,
      ratePlanId: ratePlanOf(entry.plan, entry.tier, entry.refundable).id,
      stay: stayOf(entry),
      occupancy: entry.occupancy,
      guest: GUESTS[entry.guest] as BookingFixtureInput['guest'],
      reference: `SEED${String(entry.n).padStart(6, '0')}`,
      paymentMethod: entry.method,
      confirmedAt: new Date(now.getTime() - entry.confirmedHoursAgo * 3_600_000),
    };
  });
  const fullyBooked = [
    { plan: 0, tier: 'harbor_suite', stay: { from: 10, nights: 3 } },
    { plan: 2, tier: 'lagoon_villa', stay: { from: 20, nights: 2 } },
    { plan: 2, tier: 'twin_room', stay: { from: 20, nights: 2 } },
  ].map((entry) => {
    const { fixture, roomType } = roomOf(entry.plan, entry.tier);
    return { propertyId: fixture.property.id, roomTypeId: roomType.id, stay: stayOf(entry) };
  });

  // A copy, so a caller that edits its seed never changes the next one.
  return structuredClone({
    today,
    todayByProperty: Object.fromEntries(
      properties.map((fixture, index) => [fixture.property.id, todayOf(index)]),
    ),
    leapDay,
    properties,
    amenities: AMENITIES,
    content,
    inventory,
    bookings,
    fullyBooked,
    leapStay,
  });
}

/**
 * Writes buildDemoSeed into an empty database, the bookings' policy texts by TEST_I18N.
 * Refuses (CONFLICT) if properties already exist.
 */
export async function seedDemoData(db: HotelDb, options: DemoSeedOptions): Promise<DemoSeed> {
  const { existing } = await db.orm.public.Property.aggregate((aggregate) => ({
    existing: aggregate.count(),
  }));
  if (existing > 0) {
    throw new HotelError('CONFLICT', 'The database already has properties', {
      properties: existing,
    });
  }
  const seed = buildDemoSeed(options);
  const i18n = createI18n(TEST_I18N);
  await db.transaction(async (tx) => {
    for (const property of seed.properties) await insertPropertyFixture(tx, property);
    await insertAmenities(tx, seed.amenities);
    for (const content of seed.content) await insertPropertyContent(tx, content);
    await insertInventory(tx, seed.inventory);
  });
  for (const booking of seed.bookings) {
    const fixture = seed.properties.find((entry) => entry.property.id === booking.propertyId);
    const ratePlan = fixture?.ratePlans.find((entry) => entry.id === booking.ratePlanId);
    if (!fixture || !ratePlan) throw new Error(`unknown rate plan ${booking.ratePlanId}`);
    const quote = await quoteRatePlan(db, {
      ratePlanId: booking.ratePlanId,
      stay: booking.stay,
      occupancy: booking.occupancy,
    });
    const snapshot = buildPolicySnapshot({
      refundable: ratePlan.refundable,
      policyCode: ratePlan.refundable ? fixture.policy.code : null,
      rules: ratePlan.refundable ? fixture.policy.rules : [],
      timezone: fixture.property.timezone,
      checkIn: booking.stay.checkIn,
      checkInTime: fixture.property.checkInTime,
    });
    await insertBookingFixture(db, {
      ...booking,
      quote,
      policy: { snapshot, text: renderPolicyText(snapshot, booking.guest.locale, i18n) },
    });
  }
  return seed;
}
