import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createHotelDb, type HotelDb } from '../db/client.ts';

export interface TestDatabase {
  name: string;
  url: string;
  db: HotelDb;
  /** Empties every table, keeping the schema. */
  truncate(): Promise<void>;
  drop(): Promise<void>;
}

const SAFE_NAME = /^[a-z0-9_]{1,40}$/;
const CLONE_LOCK = 4_600_001;

/** The migrated, never-used template database. Tests clone it; nothing connects to it directly. */
export function readTestDatabaseUrl(): string | null {
  const value = process.env.TEST_DATABASE_URL;
  return value && value.trim() !== '' ? value : null;
}

function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

async function onMaintenance<T>(
  templateUrl: string,
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: withDatabase(templateUrl, 'postgres') });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Clones the template (CREATE DATABASE ... TEMPLATE) into a database only the caller uses. */
export async function createTestDatabase(
  templateUrl = readTestDatabaseUrl(),
): Promise<TestDatabase> {
  if (!templateUrl) throw new Error('TEST_DATABASE_URL is not set');
  const template = decodeURIComponent(new URL(templateUrl).pathname.slice(1));
  if (!SAFE_NAME.test(template)) throw new Error(`unexpected template database name: ${template}`);
  const name = `${template}_${randomBytes(6).toString('hex')}`;
  await onMaintenance(templateUrl, async (client) => {
    await client.query('SELECT pg_advisory_lock($1)', [CLONE_LOCK]);
    try {
      await client.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [CLONE_LOCK]);
    }
  });
  const url = withDatabase(templateUrl, name);
  const db = createHotelDb({ url, poolMax: 8 });
  return {
    name,
    url,
    db,
    async truncate() {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        const { rows } = await client.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
        );
        if (rows.length > 0) {
          const tables = rows.map((row) => `"public"."${row.tablename}"`).join(', ');
          await client.query(`TRUNCATE ${tables} CASCADE`);
        }
      } finally {
        await client.end();
      }
    },
    async drop() {
      await db.close();
      await onMaintenance(templateUrl, (client) =>
        client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
      );
    },
  };
}
