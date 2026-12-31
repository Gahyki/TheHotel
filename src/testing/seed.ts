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
import { createI18n, type I18nSettings } from '../i18n/i18n.ts';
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

// An invented demo for TheHotel's own end-to-end tests: three made-up properties in three zones and
// currencies (one adds tax on top, two include it), no real place, business or review. Each
// property's texts are in English and the language of its invented place, if another; the guests
// book in the site's own locales and pay with its own methods.

export interface DemoSeedOptions {
  clock: Clock;
  /** The horizon the site runs with (settings.bookingHorizonDays); 540 by default. */
  bookingHorizonDays?: number;
  /**
   * The site's languages (settings.i18n): each demo guest books in the site locale that best
   * matches their own language (else the site's default), and the policy texts are written with it.
   */
  i18n: I18nSettings;
  /** The site's payment method ids (settings.paymentMethods): the demo bookings take them in turn. */
  paymentMethods: readonly PaymentMethod[];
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

/** English, Spanish (the first property's) and Japanese (the third's), for text they share. */
const all = (en: string, es: string, ja: string): LocalizedText => ({ en, es, ja });
/** English and Spanish: the first property, in the United States. */
const es = (en: string, spanish: string): LocalizedText => ({ en, es: spanish });
/** English and Japanese: the third property, in Japan. */
const ja = (en: string, japanese: string): LocalizedText => ({ en, ja: japanese });
/** English only: the second property, in the United Kingdom. */
const en = (text: string): LocalizedText => ({ en: text });

const AMENITIES: AmenityFixture[] = (
  [
    ['kitchen', 'kitchen', all('Full kitchen', 'Cocina completa', 'キッチン')],
    ['washer', 'washer', all('Washer and dryer', 'Lavadora y secadora', '洗濯乾燥機')],
    ['balcony', 'balcony', all('Balcony', 'Balcón', 'バルコニー')],
    ['parking', 'parking', all('Free parking', 'Estacionamiento gratis', '無料駐車場')],
    ['wifi', 'wifi', all('Free Wi-Fi', 'Wi-Fi gratis', '無料Wi-Fi')],
    ['sea_view', 'sea', all('Sea view', 'Vista al mar', '海の眺め')],
  ] as const
).map(([code, icon, name], index) => ({
  id: fixtureId('amenity', index + 1),
  code,
  icon,
  name,
  sortOrder: index,
}));

const FLEXIBLE = all('Flexible', 'Flexible', 'フレキシブル');
const NON_REFUNDABLE = all('Non-refundable', 'No reembolsable', '返金不可');
// The first and third properties share the coast; the second is in the hills.
const COAST: PlaceFixture = {
  code: 'example-coast',
  name: all('Example Coast', 'Costa de Ejemplo', '見本海岸'),
  sortOrder: 0,
};
const HILLS: PlaceFixture = {
  code: 'example-hills',
  name: en('Example Hills'),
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
  /** The language of the invented place besides English; null for English only. */
  language: 'es' | 'ja' | null;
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
    language: 'es',
    region: COAST,
    area: { code: 'example-bay', name: es('Example Bay', 'Bahía de Ejemplo'), sortOrder: 0 },
    property: {
      name: es('Example Bay Suites', 'Suites Bahía de Ejemplo'),
      tagline: es('Suites by an invented bay', 'Suites junto a una bahía inventada'),
      description: es(
        'A made-up building for tests: suites with kitchens near a beach that does not exist.',
        'Un edificio inventado para pruebas: suites con cocina cerca de una playa que no existe.',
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
      taxName: es('Sales tax', 'Impuesto sobre las ventas'),
      taxBasisPoints: 875,
      pricesIncludeTax: false,
      taxRounding: 'half_up',
    },
    tiers: [
      { code: 'harbor_suite', kind: 'suite', name: es('Harbor Suite', 'Suite Puerto') },
      { code: 'bay_room', kind: 'deluxe', name: es('Bay Room', 'Habitación Bahía') },
      { code: 'garden_room', kind: 'standard', name: es('Garden Room', 'Habitación Jardín') },
    ],
    nightlyRate: 32_000,
    rooms: {
      harbor_suite: {
        name: es('Harbor Suite with kitchen', 'Suite Puerto con cocina'),
        kingBeds: 1,
        doubleBeds: 1,
        sofaBeds: 1,
        maxGuests: 5,
        sizeSqm: 80,
        total: 2,
        amenityCodes: ['kitchen', 'balcony', 'sea_view'],
      },
      bay_room: {
        name: es('Bay Room', 'Habitación Bahía'),
        queenBeds: 1,
        doubleBeds: 0,
        maxGuests: 2,
        sizeSqm: 36,
        total: 4,
        amenityCodes: ['wifi'],
      },
      garden_room: {
        name: es('Garden Room', 'Habitación Jardín'),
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
      name: es(
        'Free cancellation until 48 hours before check-in',
        'Cancelación gratuita hasta 48 horas antes de la llegada',
      ),
      rules: [
        { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
        { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
      ],
    },
    fees: [
      {
        code: 'resort',
        name: es('Resort fee', 'Tarifa del complejo'),
        kind: 'per_night',
        amount: 2_500,
        taxable: true,
      },
      {
        code: 'occupancy_levy',
        name: es('Occupancy levy', 'Impuesto de ocupación'),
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
        name: es('Example Beach', 'Playa de Ejemplo'),
        latitude: 10.11,
        longitude: -20.21,
        minutes: 6,
        mode: 'on_foot',
      },
      {
        code: 'corner-market',
        kind: 'supermarket',
        name: es('Corner Market', 'Mercado de la esquina'),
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
    language: null,
    region: HILLS,
    area: { code: 'example-fells', name: en('Example Fells'), sortOrder: 0 },
    property: {
      name: en('Example Fells Lodge'),
      tagline: en('A lodge in invented hills'),
      description: en('A made-up lodge for tests.'),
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
      taxName: en('VAT'),
      taxBasisPoints: 2000,
      pricesIncludeTax: true,
      taxRounding: 'half_up',
    },
    tiers: [
      { code: 'loft_studio', kind: 'deluxe', name: en('Loft Studio') },
      { code: 'snug_room', kind: 'standard', name: en('Snug Room') },
    ],
    nightlyRate: 18_000,
    rooms: {
      loft_studio: {
        name: en('Loft Studio'),
        doubleBeds: 1,
        sofaBeds: 1,
        maxGuests: 3,
        sizeSqm: 40,
        total: 3,
        amenityCodes: ['kitchen'],
      },
      snug_room: {
        name: en('Snug Room'),
        doubleBeds: 1,
        maxGuests: 2,
        sizeSqm: 20,
        total: 4,
        amenityCodes: [],
      },
    },
    policy: {
      code: 'flex7d',
      name: en('Free cancellation until 7 days before check-in'),
      rules: [{ hoursBeforeCheckIn: 168, chargeBasisPoints: 0 }],
    },
    fees: [
      {
        code: 'cleaning',
        name: en('Cleaning fee'),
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
        name: en('Example Trail'),
        latitude: 50.51,
        longitude: -1.51,
        minutes: 10,
        mode: 'on_foot',
      },
    ],
  },
  {
    // Tax included and rounded up, a currency without minor units, a charge from booking on; sold
    // out entirely for two nights.
    n: 3,
    slug: 'example-isle-villas',
    language: 'ja',
    region: COAST,
    area: { code: 'example-isle', name: ja('Example Isle', '見本島'), sortOrder: 1 },
    property: {
      name: ja('Example Isle Villas', '見本島ヴィラ'),
      tagline: ja('Villas on an invented island', '架空の島のヴィラ'),
      description: ja('Made-up villas for tests.', 'テスト用の架空のヴィラです。'),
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
      taxName: ja('Tax', '税'),
      taxBasisPoints: 1000,
      pricesIncludeTax: true,
      taxRounding: 'ceil',
    },
    tiers: [
      { code: 'lagoon_villa', kind: 'suite', name: ja('Lagoon Villa', 'ラグーンヴィラ') },
      { code: 'twin_room', kind: 'standard', name: ja('Twin Room', 'ツインルーム') },
    ],
    nightlyRate: 38_000,
    rooms: {
      lagoon_villa: {
        name: ja('Lagoon Villa', 'ラグーンヴィラ'),
        doubleBeds: 2,
        maxGuests: 4,
        sizeSqm: 90,
        total: 1,
        amenityCodes: ['kitchen', 'sea_view'],
      },
      twin_room: {
        name: ja('Twin Room', 'ツインルーム'),
        singleBeds: 2,
        doubleBeds: 0,
        maxGuests: 2,
        sizeSqm: 30,
        total: 2,
        amenityCodes: [],
      },
    },
    policy: {
      code: 'part10d',
      name: ja('20% until 10 days before check-in', 'チェックイン10日前まで20%'),
      rules: [{ hoursBeforeCheckIn: 240, chargeBasisPoints: 2000 }],
    },
    fees: [],
    amenityCodes: ['wifi'],
    nearby: [],
  },
];

const PLACEHOLDER_ALT = (slug: string) =>
  all(`Outside ${slug} (placeholder)`, `Exterior de ${slug} (foto provisional)`, '外観(仮の写真)');

/** The text in English and the plan's own language only. */
function inLanguage(plan: PropertyPlan, text: LocalizedText): LocalizedText {
  return Object.fromEntries(
    Object.entries(text).filter(([locale]) => locale === 'en' || locale === plan.language),
  );
}

const SAMPLE_REVIEWS: Record<
  'en' | 'es' | 'ja',
  { title: string; body: string; authorDisplayName: string }
> = {
  en: {
    title: 'Sample review',
    body: 'Sample text: replace with real, verified reviews before going live.',
    authorDisplayName: 'Sample guest',
  },
  es: {
    title: 'Reseña de muestra',
    body: 'Texto de muestra: sustitúyalo por reseñas reales y verificadas antes de publicar.',
    authorDisplayName: 'Huésped de muestra',
  },
  ja: {
    title: 'サンプルレビュー',
    body: 'サンプルの文章です。公開前に実際の確認済みレビューに置き換えてください。',
    authorDisplayName: 'サンプル',
  },
};

/**
 * Invented guests from several countries, each with the language they would choose. A booking
 * takes the site's locale that best matches it (I18n.match), so a guest never books in a language
 * the site does not offer. Names in another script carry a Latin-script form too, which every
 * site's guestNames rules accept.
 */
const GUESTS: Record<string, Omit<BookingFixtureInput['guest'], 'locale'> & { language: string }> =
  {
    garcia: {
      email: 'lucia.garcia@example.com',
      givenName: 'Lucía',
      familyName: 'García',
      givenNameLatin: 'Lucía',
      familyNameLatin: 'García',
      phoneE164: '+525512345678',
      phoneCountry: 'MX',
      language: 'es-MX',
    },
    petrova: {
      email: 'anna.petrova@example.com',
      givenName: 'Анна',
      familyName: 'Петрова',
      givenNameLatin: 'Anna',
      familyNameLatin: 'Petrova',
      phoneE164: '+79123456789',
      phoneCountry: 'RU',
      language: 'ru',
    },
    haddad: {
      email: 'layla.haddad@example.com',
      givenName: 'ليلى',
      familyName: 'حداد',
      givenNameLatin: 'Layla',
      familyNameLatin: 'Haddad',
      phoneE164: '+201012345678',
      phoneCountry: 'EG',
      language: 'ar',
    },
    tanaka: {
      email: 'sakura.tanaka@example.com',
      givenName: 'さくら',
      familyName: '田中',
      givenNameLatin: 'Sakura',
      familyNameLatin: 'Tanaka',
      phoneE164: '+819012345678',
      phoneCountry: 'JP',
      language: 'ja',
    },
    wilson: {
      email: 'emma.wilson@example.com',
      givenName: 'Emma',
      familyName: 'Wilson',
      givenNameLatin: 'Emma',
      familyNameLatin: 'Wilson',
      phoneE164: '+14155550123',
      phoneCountry: 'US',
      language: 'en-US',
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
  const methods = options.paymentMethods;
  if (!Array.isArray(methods) || methods.length === 0) {
    throw new Error(
      "The demo seed books with the site's payment methods: pass at least one (settings.paymentMethods)",
    );
  }
  const site = createI18n(options.i18n);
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
        photo(0, inLanguage(plan, PLACEHOLDER_ALT(plan.slug))),
        ...roomEntries.map(({ roomType, room }, index) =>
          photo(50 + index, room.name, roomType.id),
        ),
      ],
      // One sample review in English, one in the property's own language.
      reviews: [9, 8].map((rating, index) => {
        const locale = index === 0 ? 'en' : (plan.language ?? 'en');
        const review = SAMPLE_REVIEWS[locale];
        return {
          id: fixtureId('review', plan.n * 100 + index),
          source: 'sample' as const,
          rating,
          locale,
          ...review,
          bodyTranslations: locale === 'en' ? null : { en: SAMPLE_REVIEWS.en.body },
          authorCountry: null,
          stayedOn: day(-(17 + index * 9)),
          publishedAt: localToInstant(day(-(12 + index * 9)), '12:00', fixture.property.timezone),
        };
      }),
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
      guest: 'garcia',
      confirmedHoursAgo: 24 * 20,
    },
    {
      n: 2,
      plan: 0,
      tier: 'harbor_suite',
      refundable: false,
      stay: { from: 10, nights: 3 },
      occupancy: { adults: 2, children: 2, rooms: 1 },
      guest: 'petrova',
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
      guest: 'haddad',
      confirmedHoursAgo: 24 * 9,
    },
    {
      n: 4,
      plan: 2,
      tier: 'twin_room',
      refundable: false,
      stay: { from: 20, nights: 2 },
      occupancy: { adults: 4, children: 0, rooms: 2 },
      guest: 'tanaka',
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
      guest: 'tanaka',
      confirmedHoursAgo: 24 * 30,
    });
  }
  const stayOf = (entry: Pick<Booked, 'plan' | 'stay'>): Stay => {
    if ('checkIn' in entry.stay) return entry.stay;
    const from = addDays(todayOf(entry.plan), entry.stay.from);
    return { checkIn: from, checkOut: addDays(from, entry.stay.nights) };
  };
  const bookings: DemoBooking[] = booked.map((entry, index) => {
    const { fixture, roomType } = roomOf(entry.plan, entry.tier);
    const { language, ...guest } = GUESTS[entry.guest] as (typeof GUESTS)[string];
    return {
      n: entry.n,
      propertyId: fixture.property.id,
      roomTypeId: roomType.id,
      ratePlanId: ratePlanOf(entry.plan, entry.tier, entry.refundable).id,
      stay: stayOf(entry),
      occupancy: entry.occupancy,
      guest: { ...guest, locale: site.match(language) ?? site.defaultLocale },
      reference: `SEED${String(entry.n).padStart(6, '0')}`,
      paymentMethod: methods[index % methods.length] as PaymentMethod,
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
 * Writes buildDemoSeed into an empty database, the bookings' policy texts in their guests' site
 * locales (options.i18n). Refuses (CONFLICT) if properties already exist, and throws when
 * options.paymentMethods is empty.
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
  const i18n = createI18n(options.i18n);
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
