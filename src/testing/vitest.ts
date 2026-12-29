import { afterAll, beforeAll, describe } from 'vitest';
import { createTestDatabase, readTestDatabaseUrl, type TestDatabase } from './database.ts';

let warned = false;

/**
 * A describe block with its own cloned database. Without TEST_DATABASE_URL it fails under CI=true
 * and is skipped (with the reason in its name) everywhere else.
 */
export function describeDb(name: string, body: (database: () => TestDatabase) => void): void {
  if (!readTestDatabaseUrl()) {
    if (process.env.CI === 'true') {
      throw new Error('TEST_DATABASE_URL is not set; database tests cannot be skipped in CI');
    }
    if (!warned) {
      warned = true;
      console.warn('Skipping database tests: TEST_DATABASE_URL is not set (run npm run test:db).');
    }
    describe.skip(`${name} [skipped: TEST_DATABASE_URL not set, run npm run test:db]`, () => {
      body(() => {
        throw new Error('no test database');
      });
    });
    return;
  }
  describe(name, () => {
    let current: TestDatabase | undefined;
    beforeAll(async () => {
      current = await createTestDatabase();
    });
    afterAll(async () => {
      await current?.drop();
    });
    body(() => {
      if (!current) throw new Error('test database not ready');
      return current;
    });
  });
}
