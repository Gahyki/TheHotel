import { afterEach, expect, it, vi } from 'vitest';
import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import { resolveSettings } from '../core/settings.ts';
import type { CancellationRule, IsoDate, Occupancy, PolicySnapshot, Stay } from '../core/types.ts';
import type { HotelDb, HotelQueryable } from '../db/client.ts';
import type { PriceLine, PriceQuote } from '../pricing/types.ts';
import { findInventoryDrift } from '../testing/bookings.ts';
import { createTestClock, type TestClock } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  type PropertyFixture,
} from '../testing/fixtures.ts';
import { describeDb } from '../testing/vitest.ts';
import { getAvailability } from './availability.ts';
import { createHold, getHold, releaseHold, sweepExpiredHolds } from './holds.ts';
import { lockInventoryDays, releaseExpiredOnDays } from './locking.ts';

// Stand-ins for section S1 (pricing, cancellation) until it merges, following its documented rules.
vi.mock('../pricing/load.ts', async () => {
  const { HotelError } = await import('../core/errors.ts');
  const { eachNight } = await import('../dates/calendar.ts');
  return {
    loadQuoteInput: () => {
      throw new Error('not used');
    },
    async quoteRatePlan(
      db: HotelQueryable,
      request: { ratePlanId: string; stay: Stay; occupancy: Occupancy },
    ): Promise<PriceQuote> {
      const plan = await db.orm.public.RatePlan.where({ id: request.ratePlanId })
        .include('roomType', (r) => r.include('property'))
        .first();
      const property = plan?.roomType?.property;
      if (!plan || !property) throw new HotelError('RATE_PLAN_NOT_FOUND');
      const fees = await db.orm.public.PropertyFee.where({ propertyId: property.id }).all();
      const { rooms, adults, children } = request.occupancy;
      const nights = eachNight(request.stay);
      const lines: PriceLine[] = nights.map((date) => ({
        kind: 'room_night',
        code: 'room',
        name: null,
        date,
        quantity: rooms,
        unitYen: plan.nightlyRateYen,
        amountYen: plan.nightlyRateYen * rooms,
        taxable: true,
      }));
      for (const fee of fees) {
        const per = { per_stay: 1, per_night: nights.length * rooms };
        const quantity =
          fee.kind === 'per_guest_night' ? nights.length * (adults + children) : per[fee.kind];
        lines.push({
          kind: 'fee',
          code: fee.code,
          name: fee.name,
          date: null,
          quantity,
          unitYen: fee.amountYen,
          amountYen: fee.amountYen * quantity,
          taxable: fee.taxable,
        });
      }
      const sum = (kind: string) =>
        lines.filter((l) => l.kind === kind).reduce((s, l) => s + l.amountYen, 0);
      const taxableYen = lines.filter((l) => l.taxable).reduce((s, l) => s + l.amountYen, 0);
      const taxYen = Math.floor((taxableYen * property.consumptionTaxBasisPoints) / 10000);
      return {
        version: 1,
        currency: 'JPY',
        nights: nights.length,
        rooms,
        lines,
        roomSubtotalYen: sum('room_night'),
        feesYen: sum('fee'),
        taxableYen,
        taxYen,
        totalYen: sum('room_night') + sum('fee') + taxYen,
        taxBasisPoints: property.consumptionTaxBasisPoints,
        taxRounding: 'floor',
      };
    },
  };
});

vi.mock('../cancellation/policy.ts', async () => {
  const { hotelLocalToInstant, hoursBetween } = await import('../dates/calendar.ts');
  const sorted = (rules: readonly CancellationRule[]) =>
    [...rules].sort((a, b) => b.hoursBeforeCheckIn - a.hoursBeforeCheckIn);
  return {
    validateCancellationRules: sorted,
    buildPolicySnapshot: (input: {
      refundable: boolean;
      policyCode: string | null;
      rules: readonly CancellationRule[];
      checkIn: IsoDate;
      checkInTime: string;
    }): PolicySnapshot => ({
      version: 1,
      refundable: input.refundable,
      policyCode: input.policyCode,
      rules: input.refundable ? sorted(input.rules) : [],
      timezone: 'Asia/Tokyo',
      checkIn: input.checkIn,
      checkInTime: input.checkInTime,
      checkInAt: hotelLocalToInstant(input.checkIn, input.checkInTime).toISOString(),
    }),
    evaluateCancellation: (
      snapshot: PolicySnapshot,
      input: { at: Date; totalYen: number; paidYen: number },
    ): CancellationEvaluation => {
      const hours = hoursBetween(input.at, new Date(snapshot.checkInAt));
      const index = snapshot.refundable
        ? snapshot.rules.findIndex((r) => r.hoursBeforeCheckIn <= hours)
        : -1;
      const bp = index === -1 ? 10000 : (snapshot.rules[index]?.chargeBasisPoints ?? 10000);
      const feeYen = Math.min(Math.floor((input.totalYen * bp) / 10000), input.paidYen);
      return {
        hoursBeforeCheckIn: hours,
        ruleIndex: index === -1 ? null : index,
        chargeBasisPoints: bp,
        feeYen,
        refundYen: input.paidYen - feeYen,
        freeCancellation: bp === 0,
      };
    },
    freeCancellationDeadline: () => null,
  };
});

const d = (value: string) => value as IsoDate;
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
const one = { adults: 2, children: 0, rooms: 1 };

function errorCode(error: unknown): string {
  return error instanceof HotelError ? error.code : String(error);
}

async function codes(runs: Promise<unknown>[]): Promise<string[]> {
  const settled = await Promise.allSettled(runs);
  return settled.map((r) => (r.status === 'fulfilled' ? 'ok' : errorCode(r.reason))).sort();
}

describeDb('holds', (database) => {
  let n = 200;
  let used: HotelDb | undefined;
  afterEach(async () => {
    if (used) expect(await findInventoryDrift(used)).toEqual([]);
    used = undefined;
  });

  async function setup(
    options: { total?: number; from?: string; to?: string; settings?: object } = {},
  ): Promise<{
    db: HotelDb;
    deps: HotelDeps;
    clock: TestClock;
    fixture: PropertyFixture;
    roomTypeId: string;
    ratePlanId: string;
  }> {
    const { db, truncate } = database();
    await truncate();
    n += 1;
    const fixture = buildPropertyFixture({ n });
    await insertPropertyFixture(db, fixture);
    const roomType = fixture.roomTypes[0];
    const ratePlan = fixture.ratePlans[0];
    if (!roomType || !ratePlan) throw new Error('fixture shape');
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: d(options.from ?? '2028-02-26'),
      to: d(options.to ?? '2028-03-04'),
      total: options.total ?? 1,
    });
    const clock = createTestClock();
    const deps = { db, clock, settings: resolveSettings(options.settings ?? {}) };
    used = db;
    return { db, deps, clock, fixture, roomTypeId: roomType.id, ratePlanId: ratePlan.id };
  }

  const stay = (checkIn: string, checkOut: string) => ({
    checkIn: d(checkIn),
    checkOut: d(checkOut),
  });
  const leapStay = stay('2028-02-28', '2028-03-01');

  async function allocated(db: HotelDb, roomTypeId: string): Promise<Record<string, number>> {
    const days = await db.orm.public.InventoryDay.where({ roomTypeId }).all();
    return Object.fromEntries(days.map((day) => [day.date, day.allocated]));
  }

  it('creates a hold that shows its property, room type with tier, rate plan and quote', async () => {
    const { db, deps, clock, fixture, roomTypeId, ratePlanId } = await setup({ total: 2 });
    const hold = await createHold(deps, {
      ratePlanId,
      stay: leapStay,
      occupancy: { adults: 2, children: 1, rooms: 1 },
      clientKey: KEY_A,
    });
    expect(hold).toMatchObject({
      propertyId: fixture.property.id,
      roomTypeId,
      ratePlanId,
      stay: leapStay,
      occupancy: { adults: 2, children: 1, rooms: 1 },
      status: 'active',
      releasedAt: null,
      releaseReason: null,
      property: {
        slug: fixture.property.slug,
        name: fixture.property.name,
        checkInTime: '15:00',
        checkOutTime: '11:00',
      },
      roomType: {
        code: 'double_king_room',
        tier: { id: fixture.tiers[0]?.id, kind: 'double_king', rank: 0, code: 'double_king' },
      },
      ratePlan: { code: 'flex', refundable: true },
      policy: { refundable: true, checkIn: '2028-02-28', checkInAt: '2028-02-28T06:00:00.000Z' },
      quote: {
        nights: 2,
        roomSubtotalYen: 60_000,
        feesYen: 3_000,
        taxYen: 6_300,
        totalYen: 69_300,
      },
    });
    expect(hold.expiresAt.getTime()).toBe(clock.now().getTime() + 15 * 60_000);
    const row = await db.orm.public.Hold.where({ id: hold.id }).first();
    expect(row).toMatchObject({ clientKey: KEY_A, quotedTotalYen: 69_300 });
    const rows = await db.orm.public.NightAllocation.where({ holdId: hold.id })
      .orderBy((a) => a.date.asc())
      .all();
    expect(rows.map((r) => [r.date, r.rooms, r.bookingId, r.expiresAt?.getTime()])).toEqual([
      ['2028-02-28', 1, null, hold.expiresAt.getTime()],
      ['2028-02-29', 1, null, hold.expiresAt.getTime()],
    ]);
    expect(await allocated(db, roomTypeId)).toMatchObject({
      '2028-02-27': 0,
      '2028-02-28': 1,
      '2028-02-29': 1,
      '2028-03-01': 0,
    });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('shows a hold with its property, tier and rate plan even when the room is sold out', async () => {
    const { db, deps, roomTypeId, ratePlanId } = await setup({ total: 1 });
    const created = await createHold(deps, {
      ratePlanId,
      stay: leapStay,
      occupancy: one,
      clientKey: null,
    });
    const [availability] = await getAvailability(deps, {
      roomTypeIds: [roomTypeId],
      stay: leapStay,
    });
    expect(availability?.availableRooms).toBe(0);
    await expect(
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: null }),
    ).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
    const shown = await getHold(deps, created.id);
    expect(shown).toEqual(created);
    await expect(getHold(deps, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({
      code: 'HOLD_NOT_FOUND',
    });
    await db.orm.public.RatePlan.where({ id: ratePlanId }).updateAndCount({ active: false });
    expect((await getHold(deps, created.id)).ratePlan.code).toBe('flex');
  });

  it('lets exactly one of 20 parallel holds take the last room', async () => {
    const { db, deps, roomTypeId, ratePlanId } = await setup({ total: 1 });
    const runs = Array.from({ length: 20 }, () =>
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: null }),
    );
    const results = await codes(runs);
    expect(results.filter((c) => c === 'ok')).toHaveLength(1);
    expect(results.filter((c) => c === 'INVENTORY_UNAVAILABLE')).toHaveLength(19);
    const days = await db.orm.public.InventoryDay.where({ roomTypeId }).all();
    for (const day of days) expect(day.allocated).toBeLessThanOrEqual(day.total);
    expect(await allocated(db, roomTypeId)).toMatchObject({ '2028-02-28': 1, '2028-02-29': 1 });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('caps one client at maxActiveHoldsPerClient, even in parallel, and refuses too many rooms', async () => {
    const { db, deps, clock, ratePlanId } = await setup({ total: 20 });
    const runs = Array.from({ length: 10 }, () =>
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: KEY_A }),
    );
    const results = await codes(runs);
    expect(results.filter((c) => c === 'ok')).toHaveLength(3);
    expect(results.filter((c) => c === 'HOLD_LIMIT_REACHED')).toHaveLength(7);
    const active = await db.orm.public.Hold.where({ clientKey: KEY_A, status: 'active' }).all();
    expect(active).toHaveLength(3);
    await expect(
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: KEY_B }),
    ).resolves.toMatchObject({ status: 'active' });
    await expect(
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: null }),
    ).resolves.toMatchObject({ status: 'active' });
    await expect(
      createHold(deps, {
        ratePlanId,
        stay: leapStay,
        occupancy: { adults: 5, children: 0, rooms: 5 },
        clientKey: KEY_B,
      }),
    ).rejects.toMatchObject({ code: 'OCCUPANCY_INVALID' });
    clock.advance({ minutes: 16 });
    await expect(
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: KEY_A }),
    ).resolves.toMatchObject({ status: 'active' });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('runs overlapping stays across 29 February in parallel without a deadlock', async () => {
    const { db, deps, roomTypeId, ratePlanId } = await setup({ total: 40 });
    const ranges = [
      ['2028-02-26', '2028-03-01'],
      ['2028-02-27', '2028-03-03'],
      ['2028-02-28', '2028-03-01'],
      ['2028-02-29', '2028-03-01'],
      ['2028-02-29', '2028-03-04'],
      ['2028-02-26', '2028-03-04'],
    ] as const;
    const transactions = vi.spyOn(db, 'transaction');
    const runs = Array.from({ length: 36 }, (_, i) => {
      const [from, to] = ranges[i % ranges.length] as readonly [string, string];
      return createHold(deps, {
        ratePlanId,
        stay: stay(from, to),
        occupancy: one,
        clientKey: null,
      });
    });
    const results = await codes(runs);
    expect(results.every((c) => c === 'ok')).toBe(true);
    // runTransaction retries a deadlock victim; one transaction per hold means there was none.
    expect(transactions).toHaveBeenCalledTimes(36);
    transactions.mockRestore();
    const expected: Record<string, number> = {};
    for (const [from, to] of ranges) {
      for (let day = new Date(`${from}T00:00:00Z`); day < new Date(`${to}T00:00:00Z`); ) {
        const key = day.toISOString().slice(0, 10);
        expected[key] = (expected[key] ?? 0) + 6;
        day = new Date(day.getTime() + 86_400_000);
      }
    }
    expect(await allocated(db, roomTypeId)).toEqual(expected);
    expect(expected['2028-02-29']).toBe(36);
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('sweeps expired holds while new holds take the same nights', async () => {
    const { db, deps, clock, roomTypeId, ratePlanId } = await setup({ total: 12 });
    const old = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        createHold(deps, {
          ratePlanId,
          stay: i % 2 ? leapStay : stay('2028-02-27', '2028-03-02'),
          occupancy: one,
          clientKey: null,
        }),
      ),
    );
    clock.advance({ minutes: 16 });
    const transactions = vi.spyOn(db, 'transaction');
    const sweeps = [sweepExpiredHolds(deps), sweepExpiredHolds(deps), sweepExpiredHolds(deps)];
    const fresh = Array.from({ length: 12 }, (_, i) =>
      createHold(deps, {
        ratePlanId,
        stay: i % 2 ? stay('2028-02-29', '2028-03-03') : leapStay,
        occupancy: one,
        clientKey: null,
      }),
    );
    const [swept, created] = await Promise.all([Promise.all(sweeps), codes(fresh)]);
    expect(created.every((c) => c === 'ok')).toBe(true);
    const released = swept.reduce((sum, r) => sum + r.released, 0);
    expect(released).toBe(12);
    // one transaction per hold made or swept, plus each sweeper's final empty look
    expect(transactions).toHaveBeenCalledTimes(12 + 12 + 3);
    transactions.mockRestore();
    const statuses = await db.orm.public.Hold.where((h) =>
      h.id.in(old.map((hold) => hold.id)),
    ).all();
    expect(statuses.every((h) => h.status === 'released' && h.releaseReason === 'expired')).toBe(
      true,
    );
    expect(await allocated(db, roomTypeId)).toMatchObject({
      '2028-02-27': 0,
      '2028-02-28': 6,
      '2028-02-29': 12,
      '2028-03-01': 6,
      '2028-03-02': 6,
    });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('frees an expired hold at once for readers and writers, then the sweep tidies it', async () => {
    const { db, deps, clock, roomTypeId, ratePlanId } = await setup({ total: 1 });
    const hold = await createHold(deps, {
      ratePlanId,
      stay: leapStay,
      occupancy: one,
      clientKey: KEY_A,
    });
    const free = async () =>
      (await getAvailability(deps, { roomTypeIds: [roomTypeId], stay: leapStay }))[0]
        ?.availableRooms;
    expect(await free()).toBe(0);
    clock.advance({ minutes: 14, seconds: 59 });
    expect(await free()).toBe(0);
    expect(await sweepExpiredHolds(deps)).toEqual({ released: 0 });
    clock.advance({ seconds: 1 });
    expect(await free()).toBe(1);
    expect(await allocated(db, roomTypeId)).toMatchObject({ '2028-02-28': 1 });
    expect(await sweepExpiredHolds(deps)).toEqual({ released: 1 });
    expect(await sweepExpiredHolds(deps)).toEqual({ released: 0 });
    const row = await db.orm.public.Hold.where({ id: hold.id }).first();
    expect(row).toMatchObject({
      status: 'released',
      releaseReason: 'expired',
      clientKey: null,
      releasedAt: clock.now(),
    });
    expect(await allocated(db, roomTypeId)).toMatchObject({ '2028-02-28': 0, '2028-02-29': 0 });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('lets a writer take an expired hold room before any sweep', async () => {
    const { db, deps, clock, ratePlanId } = await setup({ total: 1 });
    const first = await createHold(deps, {
      ratePlanId,
      stay: leapStay,
      occupancy: one,
      clientKey: null,
    });
    clock.advance({ minutes: 15 });
    const second = await createHold(deps, {
      ratePlanId,
      stay: stay('2028-02-29', '2028-03-02'),
      occupancy: one,
      clientKey: null,
    });
    expect(second.status).toBe('active');
    const firstRows = await db.orm.public.NightAllocation.where({ holdId: first.id })
      .orderBy((a) => a.date.asc())
      .all();
    // only the overlapping night was released by the writer; the hold row itself is untouched
    expect(firstRows.map((r) => [r.date, r.releasedAt !== null])).toEqual([
      ['2028-02-28', false],
      ['2028-02-29', true],
    ]);
    expect((await db.orm.public.Hold.where({ id: first.id }).first())?.status).toBe('active');
    expect(await sweepExpiredHolds(deps)).toEqual({ released: 1 });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('gives a hold back at once with releaseHold, once', async () => {
    const { db, deps, roomTypeId, ratePlanId } = await setup({ total: 1 });
    const hold = await createHold(deps, {
      ratePlanId,
      stay: leapStay,
      occupancy: one,
      clientKey: KEY_A,
    });
    await releaseHold(deps, hold.id, 'guest_abandoned');
    expect(await db.orm.public.Hold.where({ id: hold.id }).first()).toMatchObject({
      status: 'released',
      releaseReason: 'guest_abandoned',
      clientKey: null,
    });
    expect(await allocated(db, roomTypeId)).toMatchObject({ '2028-02-28': 0, '2028-02-29': 0 });
    await expect(releaseHold(deps, hold.id, 'admin')).rejects.toMatchObject({
      code: 'HOLD_NOT_ACTIVE',
    });
    await expect(
      releaseHold(deps, '00000000-0000-4000-8000-000000000000', 'admin'),
    ).rejects.toMatchObject({ code: 'HOLD_NOT_FOUND' });
    await expect(
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: null }),
    ).resolves.toMatchObject({ status: 'active' });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('refuses closed, missing and stopped nights, past stays, unknown plans and overfull rooms', async () => {
    const { db, deps, roomTypeId, ratePlanId } = await setup({ total: 2, to: '2028-03-02' });
    const attempt = (input: Partial<Parameters<typeof createHold>[1]>) =>
      createHold(deps, { ratePlanId, stay: leapStay, occupancy: one, clientKey: null, ...input });
    await expect(attempt({ stay: stay('2028-03-01', '2028-03-03') })).rejects.toMatchObject({
      code: 'INVENTORY_UNAVAILABLE',
      details: { dates: ['2028-03-02'] },
    });
    await db.orm.public.InventoryDay.where({ roomTypeId, date: '2028-02-29' }).updateAndCount({
      stopSell: true,
    });
    await expect(attempt({})).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
    await expect(attempt({ stay: stay('2028-02-24', '2028-02-26') })).rejects.toMatchObject({
      code: 'STAY_IN_PAST',
    });
    await expect(attempt({ stay: stay('2028-02-28', '2028-02-28') })).rejects.toMatchObject({
      code: 'STAY_CHECKOUT_NOT_AFTER_CHECKIN',
    });
    await expect(attempt({ stay: stay('2027-02-28', '2027-02-29') })).rejects.toMatchObject({
      code: 'DATE_INVALID',
    });
    await expect(
      attempt({ ratePlanId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toMatchObject({ code: 'RATE_PLAN_NOT_FOUND' });
    await expect(
      attempt({ occupancy: { adults: 5, children: 0, rooms: 1 } }),
    ).rejects.toMatchObject({ code: 'OCCUPANCY_INVALID', details: { maxGuests: 4 } });
    await db.orm.public.RatePlan.where({ id: ratePlanId }).updateAndCount({ active: false });
    await expect(attempt({ stay: stay('2028-02-27', '2028-02-28') })).rejects.toMatchObject({
      code: 'RATE_PLAN_NOT_FOUND',
    });
    expect(await db.orm.public.Hold.where({ roomTypeId }).all()).toEqual([]);
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('locks days in date order and releases only expired hold rows, never booked ones or holds', async () => {
    const { db, deps, clock, roomTypeId, ratePlanId } = await setup({ total: 3 });
    const hold = await createHold(deps, {
      ratePlanId,
      stay: leapStay,
      occupancy: one,
      clientKey: null,
    });
    clock.advance({ minutes: 20 });
    const released = await db.transaction(async (tx) => {
      const days = await lockInventoryDays(tx, roomTypeId, [d('2028-02-29'), d('2028-02-28')]);
      expect(days.map((day) => day.date)).toEqual(['2028-02-28', '2028-02-29']);
      const rooms = await releaseExpiredOnDays(tx, days, clock.now());
      expect(days.map((day) => day.allocated)).toEqual([0, 0]);
      return rooms;
    });
    expect(released).toBe(2);
    expect(await db.transaction((tx) => lockInventoryDays(tx, roomTypeId, []))).toEqual([]);
    expect((await db.orm.public.Hold.where({ id: hold.id }).first())?.status).toBe('active');
    expect(await findInventoryDrift(db)).toEqual([]);
  });
});
