import { expect, it } from 'vitest';
import { createHotelDeps } from '../core/deps.ts';
import { isHotelError } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import { createHold } from '../inventory/holds.ts';
import { createTestClock } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
} from '../testing/fixtures.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { describeDb } from '../testing/vitest.ts';
import { searchProperties } from './search.ts';

const stay = { checkIn: '2028-03-01' as IsoDate, checkOut: '2028-03-02' as IsoDate };
const two = { adults: 2, children: 0, rooms: 1 };
/** The charge falls closer to check-in, which validateCancellationRules refuses. */
const falling = [
  { hoursBeforeCheckIn: 72, chargeBasisPoints: 5000 },
  { hoursBeforeCheckIn: 48, chargeBasisPoints: 0 },
];

function codeOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => (isHotelError(error) ? error.code : 'not a HotelError'),
  );
}

describeDb('stored cancellation rules that break the policy rules', (database) => {
  it('are refused by the fixture inserter, and leave only their plans out of search', async () => {
    const { db, truncate } = database();
    await truncate();
    const good = buildPropertyFixture({ n: 7201 });
    const bad = buildPropertyFixture({ n: 7202 });
    expect(
      await codeOf(insertPropertyFixture(db, buildPropertyFixture({ n: 7202, rules: falling }))),
    ).toBe('CANCELLATION_RULES_INVALID');
    expect(await db.orm.public.Property.where({ id: bad.property.id }).first()).toBeNull();
    for (const fixture of [good, bad]) {
      await insertPropertyFixture(db, fixture);
      await insertInventory(
        db,
        fixture.roomTypes.map((room) => ({
          roomTypeId: room.id,
          from: stay.checkIn,
          to: stay.checkOut,
          total: 2,
        })),
      );
    }
    await db.orm.public.CancellationPolicy.where({ id: bad.policy.id }).updateAndCount({
      rules: falling,
    });
    const deps = createHotelDeps({ db, clock: createTestClock(), settings: TEST_SETTINGS });
    const { hits } = await searchProperties(deps, { stay, occupancy: two });
    const plans = (id: string) =>
      hits
        .find((hit) => hit.propertyId === id)
        ?.offers.flatMap((offer) => offer.ratePlans.map((plan) => plan.code));
    expect(plans(good.property.id)).toContain('flex');
    expect(new Set(plans(bad.property.id))).toEqual(new Set(['nonref']));
    const flex = bad.ratePlans.find((plan) => plan.refundable);
    const holding = createHold(deps, {
      ratePlanId: flex?.id ?? '',
      stay,
      occupancy: two,
      clientKey: null,
    });
    expect(await codeOf(holding)).toBe('not a HotelError');
  });
});
