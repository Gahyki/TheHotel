import { expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import { createTestClock, FIXED_NOW } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
} from '../testing/fixtures.ts';
import { describeDb } from '../testing/vitest.ts';
import { getAvailability } from './availability.ts';

const d = (value: string) => value as IsoDate;

describeDb('getAvailability', (database) => {
  const fixture = buildPropertyFixture({ n: 2 });
  const roomType = fixture.roomTypes[0];
  const ratePlan = fixture.ratePlans[0];
  const stay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-02') };

  it('reports the minimum over the nights and ignores expired holds', async () => {
    const { db } = database();
    if (!roomType || !ratePlan) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: stay.checkIn,
      to: stay.checkOut,
      total: 3,
    });
    const clock = createTestClock(FIXED_NOW);
    const leap = await db.orm.public.InventoryDay.where({
      roomTypeId: roomType.id,
      date: '2028-02-29',
    }).first();
    if (!leap) throw new Error('missing leap day');
    const hold = await db.orm.public.Hold.create({
      propertyId: fixture.property.id,
      roomTypeId: roomType.id,
      ratePlanId: ratePlan.id,
      checkIn: '2028-02-29',
      checkOut: '2028-03-01',
      rooms: 2,
      adults: 2,
      children: 0,
      quotedTotal: 1,
      quotedCurrency: fixture.property.currency,
      policySnapshot: {},
      status: 'active',
      expiresAt: new Date(clock.now().getTime() + 15 * 60_000),
    });
    await db.orm.public.NightAllocation.create({
      inventoryDayId: leap.id,
      holdId: hold.id,
      date: '2028-02-29',
      rooms: 2,
      expiresAt: hold.expiresAt,
    });
    await db.orm.public.InventoryDay.where({ id: leap.id }).updateFirst({ allocated: 2 });

    const [before] = await getAvailability({ db, clock }, { roomTypeIds: [roomType.id], stay });
    expect(before?.nights.map((n) => n.available)).toEqual([3, 1, 3]);
    expect(before?.availableRooms).toBe(1);

    clock.advance({ minutes: 16 });
    const [after] = await getAvailability({ db, clock }, { roomTypeIds: [roomType.id], stay });
    expect(after?.availableRooms).toBe(3);
  });

  it('treats a night without an inventory row as closed', async () => {
    const { db } = database();
    if (!roomType) throw new Error('fixture shape');
    const clock = createTestClock(FIXED_NOW);
    const [result] = await getAvailability(
      { db, clock },
      { roomTypeIds: [roomType.id], stay: { checkIn: d('2028-03-01'), checkOut: d('2028-03-04') } },
    );
    expect(result?.nights.map((n) => n.total)).toEqual([3, 0, 0]);
    expect(result?.availableRooms).toBe(0);
  });
});
