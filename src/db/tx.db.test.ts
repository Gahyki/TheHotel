import { expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
} from '../testing/fixtures.ts';
import { describeDb } from '../testing/vitest.ts';
import { DEADLOCK_DETECTED, sqlStateOf } from './errors.ts';
import { runTransaction } from './tx.ts';

const d = (value: string) => value as IsoDate;

describeDb('runTransaction', (database) => {
  it('retries the transaction Postgres picks as the deadlock victim', async () => {
    const { db } = database();
    const fixture = buildPropertyFixture({ n: 4 });
    const roomType = fixture.roomTypes[0];
    if (!roomType) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: d('2028-03-01'),
      to: d('2028-03-03'),
      total: 2,
    });
    const [a, b] = await db.orm.public.InventoryDay.where({ roomTypeId: roomType.id })
      .orderBy((day) => day.date.asc())
      .all();
    if (!a || !b) throw new Error('missing days');

    let arrived = 0;
    let bothLocked!: () => void;
    const together = new Promise<void>((resolve) => {
      bothLocked = resolve;
    });
    const runs = { first: 0, second: 0 };
    const crossing = (name: keyof typeof runs, first: string, second: string, retries: number) =>
      runTransaction(
        db,
        async (tx) => {
          runs[name] += 1;
          await tx.orm.public.InventoryDay.where({ id: first }).forNoKeyUpdate().first();
          if (runs[name] === 1) {
            arrived += 1;
            if (arrived === 2) bothLocked();
            await together;
          }
          await tx.orm.public.InventoryDay.where({ id: second }).forNoKeyUpdate().first();
          return name;
        },
        { retries },
      );

    const results = await Promise.allSettled([
      crossing('first', a.id, b.id, 2),
      crossing('second', b.id, a.id, 2),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(runs.first + runs.second).toBe(3);
  });

  it('gives up after the retries and rethrows the deadlock', async () => {
    const { db } = database();
    let attempts = 0;
    const deadlock = Object.assign(new Error('deadlock detected'), { sqlState: DEADLOCK_DETECTED });
    const failure = await runTransaction(
      db,
      async () => {
        attempts += 1;
        throw deadlock;
      },
      { retries: 2 },
    ).catch((error: unknown) => error);
    expect(sqlStateOf(failure)).toBe(DEADLOCK_DETECTED);
    expect(attempts).toBe(3);
  });
});
