// Drops and recreates the database named in the URL given as the first argument, so it is empty.
import pg from 'pg';

const url = new URL(process.argv[2] ?? '');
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
