import type { HotelDb, HotelTx } from './client.ts';
import { DEADLOCK_DETECTED, sqlStateOf } from './errors.ts';

/**
 * db.transaction, retried up to `retries` times when Postgres reports a deadlock (40P01). Every
 * writer uses it. `run` must touch only the database: it may run more than once.
 */
export async function runTransaction<T>(
  db: HotelDb,
  run: (tx: HotelTx) => Promise<T>,
  options: { retries?: number } = {},
): Promise<T> {
  const retries = options.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(run);
    } catch (error) {
      if (attempt >= retries || sqlStateOf(error) !== DEADLOCK_DETECTED) throw error;
    }
  }
}
