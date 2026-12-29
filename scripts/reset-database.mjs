// Drops and recreates the database named in TEST_DATABASE_URL, so it is empty. The URL comes from the
// environment, never argv, so its password does not show in the process list.
import pg from 'pg';

const url = new URL(process.env.TEST_DATABASE_URL ?? '');
const name = decodeURIComponent(url.pathname.slice(1));
if (!/^[a-z0-9_]{1,40}$/.test(name)) {
  console.error(`refusing to reset database with unexpected name: ${name}`);
  process.exit(1);
}
url.pathname = '/postgres';
const client = new pg.Client({ connectionString: url.toString() });
await client.connect();
try {
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
} finally {
  await client.end();
}
