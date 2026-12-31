import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { getBooking, previewCancellation } from '../booking/lifecycle.ts';
import { createHotelDeps } from '../core/deps.ts';
import { resolveSettings } from '../core/settings.ts';
import type { IsoDate } from '../core/types.ts';
import { addDays } from '../dates/calendar.ts';
import { i18nFor } from '../i18n/i18n.ts';
import { addressFor } from '../outbox/enqueue.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { getPropertyDetail } from '../search/property.ts';
import { searchProperties } from '../search/search.ts';
import { findInventoryDrift } from '../testing/bookings.ts';
import { createTestClock } from '../testing/clock.ts';
import { readTestDatabaseUrl } from '../testing/database.ts';
import { buildPropertyFixture, insertInventory } from '../testing/fixtures.ts';
import { fixtureId } from '../testing/ids.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { describeDb } from '../testing/vitest.ts';
import { addressOf } from './address.ts';
import { createHotelDb, type HotelDb } from './client.ts';
import { textOf } from './json.ts';

const run = promisify(execFile);
const BEFORE_TIERS = '20261230T0817_price_changed_release';
const BEFORE_GENERIC = '20261230T1846_property_tiers';

function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

async function onMaintenance(url: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: withDatabase(url, 'postgres') });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** The Prisma CLI on `url`, passed through the environment (never argv). */
async function prisma(url: string, ...args: string[]): Promise<void> {
  await run('node_modules/.bin/prisma', args, {
    env: {
      ...process.env,
      DATABASE_URL: url,
      PRISMA_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
      PRISMA_SKILLS_CHECK: '0',
    },
  });
}

/** An empty database of the test's own, migrated up to `to`, and how to drop it. */
async function databaseAt(suffix: string, to: string) {
  const template = readTestDatabaseUrl() ?? '';
  const name = `${new URL(template).pathname.slice(1)}_${suffix}_${randomBytes(4).toString('hex')}`;
  if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new Error(`unexpected database name: ${name}`);
  const url = withDatabase(template, name);
  await onMaintenance(template, `CREATE DATABASE "${name}"`);
  await prisma(url, 'db', 'migrate', '--to', to, '--no-advance-ref');
  return {
    url,
    drop: () => onMaintenance(template, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  };
}

async function withClient<T>(url: string, body: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await body(client);
  } finally {
    await client.end();
  }
}

async function insert(client: pg.Client, table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  await client.query(
    `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
}

/**
 * LocalizedText as stored before 20261230T2220_generic_properties: all five keys, zhCN and zhTW.
 */
function legacyText(en: string, ja = en, zhCN = en, zhTW = en, ko = en) {
  return { en, ja, zhCN, zhTW, ko };
}

/**
 * A Property row as written before 20261230T2220_generic_properties. That schema pinned Asia/Tokyo
 * (the column default), JPY and a Japanese address: an invented one here.
 */
function legacyProperty(id: string, slug: string, region: string, area: string) {
  return {
    id,
    slug,
    name: legacyText(
      'Example Bay House',
      '見本ベイハウス',
      '示例湾之家',
      '示例灣之家',
      '예시 베이 하우스',
    ),
    tagline: legacyText('A test stay'),
    description: legacyText('Written before properties had their own zone and currency.'),
    region,
    area,
    postalCode: '000-0000',
    prefecture: '見本県',
    municipality: '見本町',
    streetAddress: '1-2-3',
    building: '見本ビル',
    romanizedAddress: '1-2-3 Mihon-cho, Mihon Prefecture',
    latitude: 30.5,
    longitude: 140.5,
    checkInTime: '15:00',
    checkOutTime: '11:00',
    updatedAt: new Date(),
  };
}

// Rows written before 20261230T1846_property_tiers: a tier on top whose class was then called
// double_king, and room types carrying their tier's class. The migration must keep them.
describeDb('the property tiers migration on existing rows', () => {
  const fixture = buildPropertyFixture({
    n: 1,
    tiers: [
      { code: 'top_room', kind: 'suite', name: { en: 'Top Room' } },
      { code: 'garden', kind: 'deluxe', name: { en: 'Garden Room' } },
    ],
  });
  const [top, below] = fixture.tiers;
  const [topRoom, belowRoom] = fixture.roomTypes;
  let database: Awaited<ReturnType<typeof databaseAt>> | undefined;
  let db: HotelDb;

  beforeAll(async () => {
    if (!top || !below || !topRoom || !belowRoom) throw new Error('fixture shape');
    database = await databaseAt('tiers', BEFORE_TIERS);
    const { url } = database;
    await withClient(url, async (client) => {
      const { region, area, property } = fixture;
      await insert(client, 'Region', { code: region.code, name: legacyText('Example Coast') });
      await insert(client, 'Area', {
        regionCode: region.code,
        code: area.code,
        name: legacyText('Example Bay'),
      });
      await insert(
        client,
        'Property',
        legacyProperty(property.id, property.slug, region.code, area.code),
      );
      for (const [tier, kind] of [
        [top, 'double_king'],
        [below, 'deluxe'],
      ] as const) {
        await insert(client, 'RoomTier', {
          id: tier.id,
          propertyId: property.id,
          code: tier.code,
          name: legacyText(tier.name.en ?? ''),
          kind,
          rank: tier.rank,
          updatedAt: new Date(),
        });
      }
      for (const [room, kind] of [
        [topRoom, 'double_king'],
        [belowRoom, 'deluxe'],
      ] as const) {
        await insert(client, 'RoomType', {
          id: room.id,
          propertyId: property.id,
          tierId: room.tierId,
          tierKind: kind,
          code: room.code,
          name: legacyText(room.name.en ?? ''),
          description: legacyText(room.description.en ?? ''),
          maxGuests: room.maxGuests,
          sizeSqm: room.sizeSqm,
          kingBeds: 2,
          updatedAt: new Date(),
        });
      }
      for (const plan of fixture.ratePlans.filter((p) => !p.refundable)) {
        await insert(client, 'RatePlan', {
          id: plan.id,
          roomTypeId: plan.roomTypeId,
          code: plan.code,
          name: legacyText(plan.name.en ?? ''),
          refundable: false,
          nightlyRateYen: plan.nightlyRate,
          updatedAt: new Date(),
        });
      }
    });
    await prisma(url, 'db', 'migrate', '--no-advance-ref');
    db = createHotelDb({ url, poolMax: 2 });
  });

  afterAll(async () => {
    await db?.close();
    await database?.drop();
  });

  it('gives the former double_king tier the class suite, with its name and rank kept', async () => {
    const tiers = await db.orm.public.RoomTier.where({ propertyId: fixture.property.id })
      .orderBy((t) => t.rank.asc())
      .all();
    expect(tiers.map((t) => [t.rank, t.kind, t.code, textOf(t.name).en])).toEqual([
      [0, 'suite', 'top_room', 'Top Room'],
      [1, 'deluxe', 'garden', 'Garden Room'],
    ]);
    await prisma(database?.url ?? '', 'db', 'verify');
  });

  it('drops RoomType.tierKind and finds the tier by its id as minTier', async () => {
    const { rows } = await withClient(database?.url ?? '', (client) =>
      client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'RoomType' AND column_name = 'tierKind'`,
      ),
    );
    expect(rows).toEqual([]);
    const stay = { checkIn: '2028-03-01' as IsoDate, checkOut: '2028-03-03' as IsoDate };
    await insertInventory(
      db,
      fixture.roomTypes.map((room) => ({
        roomTypeId: room.id,
        from: stay.checkIn,
        to: stay.checkOut,
        total: 1,
      })),
    );
    const deps = createHotelDeps({ db, clock: createTestClock(), settings: TEST_SETTINGS });
    const result = await searchProperties(deps, {
      stay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
      minTier: top?.id ?? '',
    });
    expect(
      result.hits.flatMap((hit) => hit.offers.map((offer) => [offer.code, offer.tier.kind])),
    ).toEqual([['top_room_room', 'suite']]);
  });
});

// Rows written before 20261230T2220_generic_properties, when every property was in Asia/Tokyo and
// priced in JPY: a property with its rates and fee, a confirmed and a cancelled booking (quotes and
// email payloads at version 1), their payments and a guest. The migration must keep every row and
// value, and the library must read them as JPY in Asia/Tokyo.
describeDb('the generic properties migration on existing rows', () => {
  const n = 7;
  const ids = {
    property: fixtureId('property', n),
    tier: fixtureId('tier', n),
    roomType: fixtureId('roomType', n),
    policy: fixtureId('policy', n),
    plan: fixtureId('ratePlan', n),
    fee: fixtureId('fee', n),
    profile: fixtureId('profile', n),
    hold: fixtureId('hold', n),
    cancelledHold: fixtureId('hold', n + 1),
    booking: fixtureId('booking', n),
    cancelled: fixtureId('booking', n + 1),
    erasedProfile: fixtureId('profile', n + 1),
    erasedHold: fixtureId('hold', n + 2),
    erased: fixtureId('booking', n + 2),
    nearby: fixtureId('nearby', n),
  };
  // The other legacy name scripts (the booking's guest is 'han'), each on a profile of its own,
  // with the ISO 15924 code the migration gives it.
  const otherScripts = [
    ['latin', 'Latn', 'Hana', 'Lee'],
    ['kana', 'Hrkt', 'はな', 'やまだ'],
    ['hangul', 'Hang', '하나', '김'],
    ['mixed', 'Zyyy', 'はな', '山田'],
    ['other', 'Zyyy', 'Анна', 'Иванова'],
  ].map(([legacy, code, givenName, familyName], index) => ({
    id: fixtureId('profile', n + 10 + index),
    legacy,
    code,
    givenName,
    familyName,
  }));
  const stay = { checkIn: '2028-03-01' as IsoDate, checkOut: '2028-03-03' as IsoDate };
  const later = { checkIn: '2028-04-01' as IsoDate, checkOut: '2028-04-03' as IsoDate };
  const rules = [
    { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
    { hoursBeforeCheckIn: 24, chargeBasisPoints: 5000 },
  ];
  const snapshotOf = (checkIn: IsoDate, checkInAt: string) => ({
    version: 1,
    refundable: true,
    policyCode: 'flex48',
    rules,
    timezone: 'Asia/Tokyo',
    checkIn,
    checkInTime: '15:00',
    checkInAt,
  });
  const feeName = legacyText('Cleaning fee', '清掃料', '清洁费', '清潔費', '청소비');
  const quoteV1 = (dates: readonly string[]) => ({
    version: 1,
    currency: 'JPY',
    nights: 2,
    rooms: 1,
    lines: [
      ...dates.map((date) => ({
        kind: 'room_night',
        code: 'room',
        name: null,
        date,
        quantity: 1,
        unitYen: 42_000,
        amountYen: 42_000,
        taxable: true,
      })),
      {
        kind: 'fee',
        code: 'cleaning',
        name: feeName,
        date: null,
        quantity: 1,
        unitYen: 5_500,
        amountYen: 5_500,
        taxable: true,
      },
      {
        kind: 'consumption_tax',
        code: 'consumption_tax',
        name: null,
        date: null,
        quantity: 1,
        unitYen: 8_950,
        amountYen: 8_950,
        taxable: false,
      },
    ],
    roomSubtotalYen: 84_000,
    feesYen: 5_500,
    taxableYen: 89_500,
    taxYen: 8_950,
    totalYen: 98_450,
    taxBasisPoints: 1000,
    taxRounding: 'floor',
  });
  const payloadV1 = {
    version: 1,
    bookingId: ids.booking,
    reference: 'LEGACY0001',
    status: 'confirmed',
    locale: 'zh-CN',
    guestName: '王小明',
    propertyName: '示例湾之家',
    propertyAddress: '〒000-0000 見本県見本町1-2-3 見本ビル',
    roomTypeName: 'Twin',
    checkIn: stay.checkIn,
    checkOut: stay.checkOut,
    checkInTime: '15:00',
    checkOutTime: '11:00',
    timezone: 'Asia/Tokyo',
    nights: 2,
    rooms: 1,
    adults: 2,
    children: 0,
    currency: 'JPY',
    lines: [
      {
        kind: 'room_night',
        code: 'room',
        name: null,
        date: stay.checkIn,
        quantity: 1,
        unitYen: 42_000,
        amountYen: 42_000,
      },
      {
        kind: 'consumption_tax',
        code: 'consumption_tax',
        name: null,
        date: null,
        quantity: 1,
        unitYen: 8_950,
        amountYen: 8_950,
      },
    ],
    roomSubtotalYen: 84_000,
    feesYen: 5_500,
    taxYen: 8_950,
    totalYen: 98_450,
    policyText: 'Free cancellation until 2028-02-28 15:00.',
    cancellationFeeYen: null,
    refundYen: null,
  };
  const TABLES = [
    'Region',
    'Area',
    'Property',
    'NearbyPlace',
    'RoomTier',
    'RoomType',
    'CancellationPolicy',
    'RatePlan',
    'RateDay',
    'PropertyFee',
    'InventoryDay',
    'NightAllocation',
    'GuestProfile',
    'Hold',
    'Booking',
    'PaymentAttempt',
    'OutboundMessage',
  ];
  // In turn: pg deprecates a query on a client that is still running one.
  const counts = async (client: pg.Client) => {
    const found: Array<readonly [string, number]> = [];
    for (const table of TABLES) {
      const { rows } = await client.query(`SELECT count(*)::int AS n FROM "${table}"`);
      found.push([table, rows[0]?.n as number]);
    }
    return found;
  };
  let database: Awaited<ReturnType<typeof databaseAt>> | undefined;
  let db: HotelDb;
  let before: Awaited<ReturnType<typeof counts>> = [];

  beforeAll(async () => {
    database = await databaseAt('generic', BEFORE_GENERIC);
    const { url } = database;
    await withClient(url, async (client) => {
      const now = new Date('2028-01-10T03:00:00.000Z');
      await insert(client, 'Region', { code: 'example-coast', name: legacyText('Example Coast') });
      await insert(client, 'Area', {
        regionCode: 'example-coast',
        code: 'example-bay',
        name: legacyText('Example Bay', '見本湾', '示例湾', '示例灣', '예시 만'),
      });
      await insert(
        client,
        'Property',
        legacyProperty(ids.property, 'example-bay-house', 'example-coast', 'example-bay'),
      );
      await insert(client, 'RoomTier', {
        id: ids.tier,
        propertyId: ids.property,
        kind: 'standard',
        rank: 0,
        code: 'twin',
        name: legacyText('Twin'),
        updatedAt: now,
      });
      await insert(client, 'RoomType', {
        id: ids.roomType,
        propertyId: ids.property,
        tierId: ids.tier,
        code: 'twin',
        name: legacyText('Twin', 'ツイン', '双床房', '雙床房', '트윈'),
        description: legacyText('Two single beds.'),
        maxGuests: 2,
        sizeSqm: 24,
        singleBeds: 2,
        updatedAt: now,
      });
      await insert(client, 'CancellationPolicy', {
        id: ids.policy,
        propertyId: ids.property,
        code: 'flex48',
        name: legacyText('Flexible'),
        rules: JSON.stringify(rules),
        updatedAt: now,
      });
      await insert(client, 'RatePlan', {
        id: ids.plan,
        roomTypeId: ids.roomType,
        code: 'flex',
        name: legacyText('Flexible rate'),
        refundable: true,
        cancellationPolicyId: ids.policy,
        nightlyRateYen: 40_000,
        updatedAt: now,
      });
      for (const date of ['2028-03-01', '2028-03-02', '2028-04-01', '2028-04-02']) {
        await insert(client, 'RateDay', { ratePlanId: ids.plan, date, nightlyRateYen: 42_000 });
      }
      await insert(client, 'PropertyFee', {
        id: ids.fee,
        propertyId: ids.property,
        code: 'cleaning',
        name: feeName,
        kind: 'per_stay',
        amountYen: 5_500,
        taxable: true,
      });
      await insert(client, 'GuestProfile', {
        id: ids.profile,
        email: 'guest@example.com',
        givenName: '小明',
        familyName: '王',
        nameScript: 'han',
        preferredLocale: 'zh-TW',
        updatedAt: now,
      });
      for (const profile of otherScripts) {
        await insert(client, 'GuestProfile', {
          id: profile.id,
          email: `${profile.legacy}@example.com`,
          givenName: profile.givenName,
          familyName: profile.familyName,
          nameScript: profile.legacy,
          preferredLocale: 'en',
          updatedAt: now,
        });
      }
      for (const [booking, hold, dates, status] of [
        [ids.booking, ids.hold, stay, 'converted'],
        [ids.cancelled, ids.cancelledHold, later, 'converted'],
      ] as const) {
        await insert(client, 'Hold', {
          id: hold,
          propertyId: ids.property,
          roomTypeId: ids.roomType,
          ratePlanId: ids.plan,
          checkIn: dates.checkIn,
          checkOut: dates.checkOut,
          rooms: 1,
          adults: 2,
          children: 0,
          quotedTotalYen: 98_450,
          policySnapshot: snapshotOf(dates.checkIn, `${dates.checkIn}T06:00:00.000Z`),
          status,
          expiresAt: now,
          updatedAt: now,
        });
        const cancelled = booking === ids.cancelled;
        const nights = [dates.checkIn, addDays(dates.checkIn, 1)];
        await insert(client, 'Booking', {
          id: booking,
          reference: cancelled ? 'LEGACY0002' : 'LEGACY0001',
          propertyId: ids.property,
          roomTypeId: ids.roomType,
          ratePlanId: ids.plan,
          holdId: hold,
          guestProfileId: ids.profile,
          status: cancelled ? 'cancelled' : 'confirmed',
          checkIn: dates.checkIn,
          checkOut: dates.checkOut,
          checkInAt: new Date(`${dates.checkIn}T06:00:00.000Z`),
          nights: 2,
          rooms: 1,
          adults: 2,
          children: 0,
          locale: 'zh-CN',
          guestGivenName: '小明',
          guestFamilyName: '王',
          guestEmail: 'guest@example.com',
          roomSubtotalYen: 84_000,
          feesYen: 5_500,
          taxYen: 8_950,
          totalYen: 98_450,
          priceBreakdown: quoteV1(nights),
          policyText: 'Free cancellation until 48 hours before check-in.',
          policyLocale: 'zh-CN',
          policySnapshot: snapshotOf(dates.checkIn, `${dates.checkIn}T06:00:00.000Z`),
          paymentMethod: 'card',
          paidYen: 98_450,
          refundedYen: cancelled ? 49_225 : 0,
          cancellationFeeYen: cancelled ? 49_225 : null,
          cancelledBy: cancelled ? 'guest' : null,
          cancellationCode: cancelled ? 'staff_cancelled' : null,
          cancelledAt: cancelled ? now : null,
          confirmedAt: now,
          updatedAt: now,
        });
        await insert(client, 'PaymentAttempt', {
          id: randomUUID(),
          bookingId: booking,
          operation: 'authorize',
          attemptNo: 1,
          method: 'card',
          status: 'succeeded',
          amountYen: 98_450,
          idempotencyKey: `legacy:${booking}:authorize:1`,
          providerReference: `pay_${booking.slice(-4)}`,
          requestedAt: now,
          completedAt: now,
        });
        for (const [i, date] of nights.entries()) {
          const day = fixtureId('photo', n * 100 + i + (cancelled ? 10 : 0));
          await insert(client, 'InventoryDay', {
            id: day,
            roomTypeId: ids.roomType,
            date,
            total: 3,
            allocated: cancelled ? 0 : 1,
            updatedAt: now,
          });
          if (!cancelled) {
            await insert(client, 'NightAllocation', {
              id: randomUUID(),
              inventoryDayId: day,
              holdId: hold,
              bookingId: booking,
              date,
              rooms: 1,
            });
          }
        }
      }
      await insert(client, 'OutboundMessage', {
        id: randomUUID(),
        kind: 'booking_confirmation',
        status: 'pending',
        dedupeKey: `booking_confirmation:${ids.booking}`,
        locale: 'zh-CN',
        toEmail: 'guest@example.com',
        bookingId: ids.booking,
        payload: payloadV1,
        availableAt: now,
      });
      // A guest erased before the upgrade, as eraseProfile then left them: the profile and the
      // booking without personal fields, the messages redacted to an empty payload.
      await insert(client, 'GuestProfile', {
        id: ids.erasedProfile,
        preferredLocale: 'ja',
        anonymizedAt: now,
        updatedAt: now,
      });
      await insert(client, 'Hold', {
        id: ids.erasedHold,
        propertyId: ids.property,
        roomTypeId: ids.roomType,
        ratePlanId: ids.plan,
        checkIn: '2028-05-01',
        checkOut: '2028-05-03',
        rooms: 1,
        adults: 2,
        children: 0,
        quotedTotalYen: 98_450,
        policySnapshot: snapshotOf('2028-05-01' as IsoDate, '2028-05-01T06:00:00.000Z'),
        status: 'converted',
        expiresAt: now,
        updatedAt: now,
      });
      await insert(client, 'Booking', {
        id: ids.erased,
        reference: 'LEGACY0003',
        propertyId: ids.property,
        roomTypeId: ids.roomType,
        ratePlanId: ids.plan,
        holdId: ids.erasedHold,
        guestProfileId: ids.erasedProfile,
        status: 'cancelled',
        checkIn: '2028-05-01',
        checkOut: '2028-05-03',
        checkInAt: new Date('2028-05-01T06:00:00.000Z'),
        nights: 2,
        rooms: 1,
        adults: 2,
        children: 0,
        locale: 'ja',
        roomSubtotalYen: 84_000,
        feesYen: 5_500,
        taxYen: 8_950,
        totalYen: 98_450,
        priceBreakdown: quoteV1(['2028-05-01', '2028-05-02']),
        policyText: 'Free cancellation until 48 hours before check-in.',
        policyLocale: 'ja',
        policySnapshot: snapshotOf('2028-05-01' as IsoDate, '2028-05-01T06:00:00.000Z'),
        paymentMethod: 'card',
        paidYen: 98_450,
        refundedYen: 98_450,
        cancellationFeeYen: 0,
        cancelledBy: 'admin',
        cancellationCode: 'staff_cancelled',
        cancelledAt: now,
        confirmedAt: now,
        anonymizedAt: now,
        updatedAt: now,
      });
      for (const [kind, status] of [
        ['booking_confirmation', 'sent'],
        ['booking_cancellation', 'cancelled'],
      ] as const) {
        await insert(client, 'OutboundMessage', {
          id: randomUUID(),
          kind,
          status,
          dedupeKey: `${kind}:${ids.erased}`,
          locale: 'ja',
          toEmail: null,
          bookingId: ids.erased,
          payload: {},
          availableAt: now,
          sentAt: status === 'sent' ? now : null,
          redactedAt: now,
        });
      }
      await insert(client, 'NearbyPlace', {
        id: ids.nearby,
        propertyId: ids.property,
        code: 'example-beach',
        kind: 'beach',
        name: legacyText('Example Beach', '見本ビーチ'),
        latitude: 30.51,
        longitude: 140.51,
        minutes: 12,
        mode: 'drive',
      });
      before = await counts(client);
    });
    await prisma(url, 'db', 'migrate', '--no-advance-ref');
    db = createHotelDb({ url, poolMax: 2 });
  });

  afterAll(async () => {
    await db?.close();
    await database?.drop();
  });

  it('keeps every row, and the database matches the contract', async () => {
    const after = await withClient(database?.url ?? '', counts);
    expect(after).toEqual(before);
    expect(before.every(([, rows]) => rows > 0)).toBe(true);
    await prisma(database?.url ?? '', 'db', 'verify');
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('makes the property an Asia/Tokyo, JPY, JP one with its address and tax', async () => {
    const row = await db.orm.public.Property.where({ id: ids.property }).first();
    expect(row).toMatchObject({
      countryCode: 'JP',
      postalCode: '000-0000',
      administrativeArea: '見本県',
      locality: '見本町',
      addressLine1: '1-2-3',
      addressLine2: '見本ビル',
      timezone: 'Asia/Tokyo',
      currency: 'JPY',
      taxName: { en: 'Tax' },
      taxBasisPoints: 1000,
      pricesIncludeTax: false,
      taxRounding: 'floor',
    });
    // The forms each language's emails used: romanized for en and ko, Japanese for ja and zh.
    const romanized = '1-2-3 Mihon-cho, Mihon Prefecture';
    const japanese = '〒000-0000 見本県見本町1-2-3 見本ビル';
    expect(row?.addressForms).toEqual({
      en: romanized,
      ko: romanized,
      ja: japanese,
      'zh-CN': japanese,
      'zh-TW': japanese,
    });
    const i18n = i18nFor(resolveSettings(TEST_SETTINGS));
    const address = addressOf(row as NonNullable<typeof row>);
    expect(
      ['en', 'ko', 'ja', 'zh-CN', 'zh-TW'].map((locale) => addressFor(address, locale, i18n)),
    ).toEqual([romanized, romanized, japanese, japanese, japanese]);
    expect(row?.name).toEqual({
      en: 'Example Bay House',
      ja: '見本ベイハウス',
      'zh-CN': '示例湾之家',
      'zh-TW': '示例灣之家',
      ko: '예시 베이 하우스',
    });
    const deps = createHotelDeps({ db, clock: createTestClock(), settings: TEST_SETTINGS });
    const detail = await getPropertyDetail(deps, { slug: 'example-bay-house' });
    expect(detail).toMatchObject({
      timezone: 'Asia/Tokyo',
      currency: 'JPY',
      tax: { name: { en: 'Tax' }, basisPoints: 1000, included: false },
      address: {
        countryCode: 'JP',
        administrativeArea: '見本県',
        forms: { en: '1-2-3 Mihon-cho, Mihon Prefecture' },
      },
    });
    expect(detail.area.name['zh-TW']).toBe('示例灣');
    expect(detail.roomTypes[0]?.name['zh-CN']).toBe('双床房');
  });

  it('turns version-1 quotes into version 2 with the same amounts, and a new quote agrees', async () => {
    const deps = createHotelDeps({ db, clock: createTestClock(), settings: TEST_SETTINGS });
    const view = await getBooking(deps, ids.booking);
    const expected: PriceQuote = {
      version: 2,
      currency: 'JPY',
      nights: 2,
      rooms: 1,
      lines: [
        ...['2028-03-01', '2028-03-02'].map((date) => ({
          kind: 'room_night' as const,
          code: 'room',
          name: null,
          date: date as IsoDate,
          quantity: 1,
          unitAmount: 42_000,
          amount: 42_000,
          taxable: true,
        })),
        {
          kind: 'fee',
          code: 'cleaning',
          name: {
            en: 'Cleaning fee',
            ja: '清掃料',
            'zh-CN': '清洁费',
            'zh-TW': '清潔費',
            ko: '청소비',
          },
          date: null,
          quantity: 1,
          unitAmount: 5_500,
          amount: 5_500,
          taxable: true,
        },
        {
          kind: 'tax',
          code: 'tax',
          name: null,
          date: null,
          quantity: 1,
          unitAmount: 8_950,
          amount: 8_950,
          taxable: false,
        },
      ],
      roomSubtotal: 84_000,
      feeTotal: 5_500,
      taxableAmount: 89_500,
      taxAmount: 8_950,
      total: 98_450,
      taxName: { en: 'Tax' },
      taxBasisPoints: 1000,
      taxIncluded: false,
      taxRounding: 'floor',
    };
    expect(view.quote).toEqual(expected);
    expect(view).toMatchObject({
      currency: 'JPY',
      locale: 'zh-CN',
      policy: { locale: 'zh-CN', snapshot: { timezone: 'Asia/Tokyo', version: 1 } },
      payment: { method: 'card', paidAmount: 98_450, refundedAmount: 0 },
    });
    expect(view.payment.attempts.map((a) => [a.amount, a.currency])).toEqual([[98_450, 'JPY']]);
    const fresh = await quoteRatePlan(db, {
      ratePlanId: ids.plan,
      stay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    expect(fresh).toEqual({
      ...expected,
      lines: expected.lines.map((line) =>
        line.kind === 'tax' ? { ...line, name: { en: 'Tax' } } : line,
      ),
    });
    const cancelled = await getBooking(deps, ids.cancelled);
    expect(cancelled.cancellation?.fee).toBe(49_225);
    expect(cancelled.payment.refundedAmount).toBe(49_225);
    const row = await db.orm.public.Booking.where({ id: ids.booking }).first();
    expect(row).toMatchObject({ currency: 'JPY', taxIncluded: false, total: 98_450 });
  });

  it('turns version-1 email payloads into version 2', async () => {
    const message = await db.orm.public.OutboundMessage.where({ bookingId: ids.booking }).first();
    const {
      cancellationFeeYen: _f,
      refundYen: _r,
      feesYen: _e,
      taxYen: _t,
      totalYen: _o,
      ...kept
    } = payloadV1;
    const { roomSubtotalYen: _s, lines: _l, ...rest } = kept;
    expect(message?.payload).toEqual({
      ...rest,
      version: 2,
      roomSubtotal: 84_000,
      feeTotal: 5_500,
      taxAmount: 8_950,
      taxIncluded: false,
      total: 98_450,
      cancellationFee: null,
      refundAmount: null,
      lines: [
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: stay.checkIn,
          quantity: 1,
          unitAmount: 42_000,
          amount: 42_000,
        },
        {
          kind: 'tax',
          code: 'tax',
          name: null,
          date: null,
          quantity: 1,
          unitAmount: 8_950,
          amount: 8_950,
        },
      ],
    });
    expect(message?.locale).toBe('zh-CN');
    const profile = await db.orm.public.GuestProfile.where({ id: ids.profile }).first();
    expect(profile?.preferredLocale).toBe('zh-TW');
  });

  it('keeps a guest erased before the upgrade as erasure left them, messages redacted and empty', async () => {
    const messages = await db.orm.public.OutboundMessage.where({ bookingId: ids.erased }).all();
    expect(messages.map((message) => [message.status, message.toEmail, message.payload])).toEqual(
      expect.arrayContaining([
        ['sent', null, {}],
        ['cancelled', null, {}],
      ]),
    );
    expect(messages.every((message) => message.redactedAt !== null)).toBe(true);
    const profile = await db.orm.public.GuestProfile.where({ id: ids.erasedProfile }).first();
    expect(profile).toMatchObject({ email: null, givenName: null, nameScript: null });
    expect(profile?.anonymizedAt).not.toBeNull();
    const deps = createHotelDeps({ db, clock: createTestClock(), settings: TEST_SETTINGS });
    const erased = await getBooking(deps, ids.erased);
    expect(erased).toMatchObject({
      currency: 'JPY',
      guest: { givenName: null, familyName: null, email: null },
      payment: { paidAmount: 98_450, refundedAmount: 98_450 },
    });
    // The redaction check holds again: an erased message cannot take a payload back.
    const write = await withClient(database?.url ?? '', (client) =>
      client
        .query(`UPDATE "OutboundMessage" SET "payload" = '{"version": 2}' WHERE "bookingId" = $1`, [
          ids.erased,
        ])
        .catch((error: unknown) => error),
    );
    expect(String(write)).toMatch(/outbound_message_redacted/);
  });

  it('turns the stored name script into its ISO 15924 code and keeps the travel mode', async () => {
    const profile = await db.orm.public.GuestProfile.where({ id: ids.profile }).first();
    expect(profile?.nameScript).toBe('Hani');
    for (const other of otherScripts) {
      const row = await db.orm.public.GuestProfile.where({ id: other.id }).first();
      expect([other.legacy, row?.nameScript]).toEqual([other.legacy, other.code]);
    }
    const place = await db.orm.public.NearbyPlace.where({ id: ids.nearby }).first();
    expect(place).toMatchObject({ kind: 'beach', mode: 'drive', minutes: 12 });
    const deps = createHotelDeps({ db, clock: createTestClock(), settings: TEST_SETTINGS });
    const detail = await getPropertyDetail(deps, { slug: 'example-bay-house' });
    expect(detail.nearby.map((entry) => [entry.code, entry.mode])).toEqual([
      ['example-beach', 'drive'],
    ]);
    await db.orm.public.NearbyPlace.where({ id: ids.nearby }).updateFirst({ mode: 'ferry' });
    expect((await db.orm.public.NearbyPlace.where({ id: ids.nearby }).first())?.mode).toBe('ferry');
    const refused = await withClient(database?.url ?? '', async (client) => [
      await client
        .query(`UPDATE "NearbyPlace" SET "mode" = 'By Ferry' WHERE "id" = $1`, [ids.nearby])
        .catch((error: unknown) => error),
      await client
        .query(`UPDATE "GuestProfile" SET "nameScript" = 'han' WHERE "id" = $1`, [ids.profile])
        .catch((error: unknown) => error),
    ]);
    expect(refused.map(String)).toEqual([
      expect.stringMatching(/nearby_place_mode/),
      expect.stringMatching(/guest_profile_name_script/),
    ]);
  });

  it('gives every earlier booking the payment deadline the defaults give, from when it was made', async () => {
    const bookings = await db.orm.public.Booking.all();
    expect(bookings.length).toBeGreaterThan(0);
    for (const booking of bookings) {
      expect(booking.paymentDeadline.getTime() - booking.createdAt.getTime()).toBe(20 * 60_000);
      expect(booking.paymentDescription).toBeNull();
    }
    const holds = await db.orm.public.Hold.all();
    expect(holds.map((hold) => hold.quotedCurrency)).toEqual(holds.map(() => null));
  });

  it('works out cancellation deadlines in Asia/Tokyo from the kept snapshot', async () => {
    // 30 hours before check-in at 15:00 in Tokyo (06:00Z): inside 48 hours, outside 24.
    const deps = createHotelDeps({
      db,
      clock: createTestClock('2028-02-29T00:00:00.000Z'),
      settings: TEST_SETTINGS,
    });
    expect(await previewCancellation(deps, ids.booking)).toMatchObject({
      fee: 49_225,
      refund: 49_225,
    });
    const search = await searchProperties(deps, {
      stay: later,
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    expect(search.hits.map((hit) => [hit.slug, hit.currency, hit.fromTotal])).toEqual([
      ['example-bay-house', 'JPY', 98_450],
    ]);
  });
});
