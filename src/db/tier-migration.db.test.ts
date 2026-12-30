import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHotelDeps } from '../core/deps.ts';
import type { IsoDate } from '../core/types.ts';
import { searchProperties } from '../search/search.ts';
import { createTestClock } from '../testing/clock.ts';
import { readTestDatabaseUrl } from '../testing/database.ts';
import { buildPropertyFixture, insertInventory, sameText } from '../testing/fixtures.ts';
import { describeDb } from '../testing/vitest.ts';
import { createHotelDb, type HotelDb } from './client.ts';

const run = promisify(execFile);
const BEFORE_TIERS = '20261230T0817_price_changed_release';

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

// Rows written before 20261230T1846_property_tiers: a Double King tier on top (the only rank its
// class could have) and room types carrying their tier's class. The migration must keep them.
describeDb('the property tiers migration on existing rows', () => {
  const fixture = buildPropertyFixture({
    n: 1,
    tiers: [
      { code: 'double_king', kind: 'suite', name: sameText('Double King') },
      { code: 'garden', kind: 'deluxe', name: sameText('Garden Room') },
    ],
  });
  const [top, below] = fixture.tiers;
  const [topRoom, belowRoom] = fixture.roomTypes;
  let template = '';
  let name = '';
  let url = '';
  let db: HotelDb;

  beforeAll(async () => {
    if (!top || !below || !topRoom || !belowRoom) throw new Error('fixture shape');
    template = readTestDatabaseUrl() ?? '';
    name = `${new URL(template).pathname.slice(1)}_tiers_${randomBytes(4).toString('hex')}`;
    if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new Error(`unexpected database name: ${name}`);
    url = withDatabase(template, name);
    await onMaintenance(template, `CREATE DATABASE "${name}"`);
    await prisma(url, 'db', 'migrate', '--to', BEFORE_TIERS, '--no-advance-ref');
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const { region, area, property } = fixture;
      await client.query(`INSERT INTO "Region" (code, name) VALUES ($1, $2)`, [
        region.code,
        region.name,
      ]);
      await client.query(`INSERT INTO "Area" ("regionCode", code, name) VALUES ($1, $2, $3)`, [
        region.code,
        area.code,
        area.name,
      ]);
      const columns = Object.keys(property);
      await client.query(
        `INSERT INTO "Property" (${columns.map((c) => `"${c}"`).join(', ')}, "updatedAt")
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}, now())`,
        Object.values(property),
      );
      for (const [tier, kind] of [
        [top, 'double_king'],
        [below, 'deluxe'],
      ] as const) {
        await client.query(
          `INSERT INTO "RoomTier" (id, "propertyId", code, name, kind, rank, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, now())`,
          [tier.id, property.id, tier.code, tier.name, kind, tier.rank],
        );
      }
      for (const [room, kind] of [
        [topRoom, 'double_king'],
        [belowRoom, 'deluxe'],
      ] as const) {
        await client.query(
          `INSERT INTO "RoomType" (id, "propertyId", "tierId", "tierKind", code, name, description,
             "maxGuests", "sizeSqm", "kingBeds", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 2, now())`,
          [
            room.id,
            property.id,
            room.tierId,
            kind,
            room.code,
            room.name,
            room.description,
            room.maxGuests,
            room.sizeSqm,
          ],
        );
      }
      for (const plan of fixture.ratePlans.filter((p) => !p.refundable)) {
        await client.query(
          `INSERT INTO "RatePlan" (id, "roomTypeId", code, name, refundable, "nightlyRateYen", "updatedAt")
           VALUES ($1, $2, $3, $4, false, $5, now())`,
          [plan.id, plan.roomTypeId, plan.code, plan.name, plan.nightlyRateYen],
        );
      }
    } finally {
      await client.end();
    }
    await prisma(url, 'db', 'migrate', '--no-advance-ref');
    db = createHotelDb({ url, poolMax: 2 });
  });

  afterAll(async () => {
    await db?.close();
    if (template) await onMaintenance(template, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  });

  it('gives the former Double King tier the class suite, with its name and rank kept', async () => {
    const tiers = await db.orm.public.RoomTier.where({ propertyId: fixture.property.id })
      .orderBy((t) => t.rank.asc())
      .all();
    expect(tiers.map((t) => [t.rank, t.kind, t.code, t.name.en])).toEqual([
      [0, 'suite', 'double_king', 'Double King'],
      [1, 'deluxe', 'garden', 'Garden Room'],
    ]);
    await prisma(url, 'db', 'verify');
  });

  it('drops RoomType.tierKind and finds the tier by its id as minTier', async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const { rows } = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'RoomType' AND column_name = 'tierKind'`,
      );
      expect(rows).toEqual([]);
    } finally {
      await client.end();
    }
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
    const deps = createHotelDeps({ db, clock: createTestClock() });
    const result = await searchProperties(deps, {
      stay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
      minTier: top?.id ?? '',
    });
    expect(
      result.hits.flatMap((hit) => hit.offers.map((offer) => [offer.code, offer.tier.kind])),
    ).toEqual([['double_king_room', 'suite']]);
  });
});
