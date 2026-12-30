import { expect, it } from 'vitest';
import type { IsoDate, PolicySnapshot } from '../core/types.ts';
import { localToInstant } from '../dates/calendar.ts';
import { getAvailability } from '../inventory/availability.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { findInventoryDrift, insertBookingFixture } from './bookings.ts';
import { createTestClock } from './clock.ts';
import {
  buildPropertyFixture,
  FIXTURE_CURRENCY,
  FIXTURE_TIME_ZONE,
  insertInventory,
  insertPropertyFixture,
} from './fixtures.ts';
import { describeDb } from './vitest.ts';

const d = (value: string) => value as IsoDate;

const sampleQuote: PriceQuote = {
  version: 2,
  currency: FIXTURE_CURRENCY,
  nights: 2,
  rooms: 1,
  lines: [
    {
      kind: 'room_night',
      code: 'room',
      name: null,
      date: d('2028-02-28'),
      quantity: 1,
      unitAmount: 30_000,
      amount: 30_000,
      taxable: true,
    },
    {
      kind: 'room_night',
      code: 'room',
      name: null,
      date: d('2028-02-29'),
      quantity: 1,
      unitAmount: 30_000,
      amount: 30_000,
      taxable: true,
    },
    {
      kind: 'tax',
      code: 'tax',
      name: { en: 'Tax' },
      date: null,
      quantity: 1,
      unitAmount: 6_000,
      amount: 6_000,
      taxable: false,
    },
  ],
  roomSubtotal: 60_000,
  feeTotal: 0,
  taxableAmount: 60_000,
  taxAmount: 6_000,
  total: 66_000,
  taxName: { en: 'Tax' },
  taxBasisPoints: 1000,
  taxIncluded: false,
  taxRounding: 'floor',
};

describeDb('insertBookingFixture', (database) => {
  const fixture = buildPropertyFixture({ n: 3 });
  const roomType = fixture.roomTypes[0];
  const ratePlan = fixture.ratePlans[0];
  const stay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') };
  const snapshot: PolicySnapshot = {
    version: 1,
    refundable: true,
    policyCode: fixture.policy.code,
    rules: fixture.policy.rules,
    timezone: FIXTURE_TIME_ZONE,
    checkIn: stay.checkIn,
    checkInTime: '15:00',
    checkInAt: localToInstant(stay.checkIn, '15:00', FIXTURE_TIME_ZONE).toISOString(),
  };

  it('books the last room across 29 February and keeps it sold whatever the clock says', async () => {
    const { db } = database();
    if (!roomType || !ratePlan) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: stay.checkIn,
      to: stay.checkOut,
      total: 1,
    });
    const clock = createTestClock();
    await insertBookingFixture(db, {
      n: 1,
      propertyId: fixture.property.id,
      roomTypeId: roomType.id,
      ratePlanId: ratePlan.id,
      stay,
      guest: {
        email: 'wang@example.com',
        givenName: '小明',
        familyName: '王',
        givenNameLatin: 'Xiaoming',
        familyNameLatin: 'Wang',
        phoneE164: '+8613800138000',
        phoneCountry: 'CN',
        locale: 'zh-CN',
      },
      quote: sampleQuote,
      policy: { snapshot, text: '入住前48小时可免费取消。' },
      reference: 'FIXTURE001',
      confirmedAt: clock.now(),
    });
    expect(await findInventoryDrift(db)).toEqual([]);
    clock.advance({ days: 30 });
    const [availability] = await getAvailability(
      { db, clock },
      { roomTypeIds: [roomType.id], stay },
    );
    expect(availability?.nights.map((night) => night.inUse)).toEqual([1, 1]);
    expect(availability?.availableRooms).toBe(0);
  });

  it('reports a night whose counter drifted from its allocations', async () => {
    const { db } = database();
    if (!roomType) throw new Error('fixture shape');
    const day = await db.orm.public.InventoryDay.where({
      roomTypeId: roomType.id,
      date: '2028-02-29',
    }).first();
    if (!day) throw new Error('missing day');
    await db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ allocated: 0 });
    expect(await findInventoryDrift(db)).toEqual([
      { inventoryDayId: day.id, date: '2028-02-29', allocated: 0, unreleasedRooms: 1 },
    ]);
  });
});
