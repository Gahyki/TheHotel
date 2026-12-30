import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createHotelDeps, type HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, PolicySnapshot, Stay } from '../core/types.ts';
import { addDays, eachNight, hotelLocalToInstant } from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { DEADLOCK_DETECTED, sqlStateOf } from '../db/errors.ts';
import { createHold } from '../inventory/holds.ts';
import { lockInventoryDays, releaseExpiredOnDays } from '../inventory/locking.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { compareText } from '../search/views.ts';
import {
  type BookingFixtureInput,
  createTestAdmin,
  findInventoryDrift,
  insertBookingFixture,
} from '../testing/bookings.ts';
import { createTestClock, FIXED_NOW } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  type PropertyFixture,
} from '../testing/fixtures.ts';
import { expireHoldNow } from '../testing/holds.ts';
import { fixtureId } from '../testing/ids.ts';
import { describeDb } from '../testing/vitest.ts';
import {
  getInventoryCalendar,
  listBookingsForAdmin,
  listPropertiesForAdmin,
  setInventory,
} from './services.ts';
import type { VerifiedAdmin } from './types.ts';

// S2 (inventory writers) is built in parallel: each call goes to the real function and falls back
// to a stand-in of its documented contract only while the real one is still a stub.
const { preferReal } = vi.hoisted(() => {
  const stub = (error: unknown) =>
    error instanceof Error && error.message.startsWith('not implemented:');
  function preferReal<A extends unknown[], R>(
    real: (...args: A) => R,
    standIn: (...args: A) => R,
  ): (...args: A) => R {
    return (...args) => {
      try {
        const result = real(...args);
        if (!(result instanceof Promise)) return result;
        return result.catch((error: unknown) => {
          if (stub(error)) return standIn(...args);
          throw error;
        }) as R;
      } catch (error) {
        if (stub(error)) return standIn(...args);
        throw error;
      }
    };
  }
  return { preferReal };
});

vi.mock('../inventory/locking.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../inventory/locking.ts')>();
  const lock: typeof real.lockInventoryDays = async (tx, roomTypeId, dates) => {
    const rows = await tx.orm.public.InventoryDay.where({ roomTypeId })
      .where((day) => day.date.in([...dates]))
      .orderBy((day) => day.date.asc())
      .forNoKeyUpdate()
      .all();
    return rows.map((row) => ({
      id: row.id,
      date: row.date as IsoDate,
      total: row.total,
      allocated: row.allocated,
      stopSell: row.stopSell,
    }));
  };
  const release: typeof real.releaseExpiredOnDays = async (tx, days, now) => {
    if (days.length === 0) return 0;
    const ids = days.map((day) => day.id);
    const released = await tx.orm.public.NightAllocation.where((row) => row.inventoryDayId.in(ids))
      .where({ releasedAt: null, bookingId: null })
      .where((row) => row.expiresAt.lte(now))
      .select('inventoryDayId', 'rooms')
      .updateAll({ releasedAt: now });
    const byDay = new Map<string, number>();
    for (const row of released)
      byDay.set(row.inventoryDayId, (byDay.get(row.inventoryDayId) ?? 0) + row.rooms);
    for (const [id, rooms] of byDay) {
      await tx.orm.public.InventoryDay.where({ id }).updateFirst((day, { fns }) => ({
        allocated: fns.raw`${day.allocated} - ${fns.raw`${rooms}`.returns('pg/int4@1')}`.returns(
          'pg/int4@1',
        ),
      }));
    }
    return released.reduce((sum, row) => sum + row.rooms, 0);
  };
  return {
    ...real,
    lockInventoryDays: vi.fn(preferReal(real.lockInventoryDays, lock)),
    releaseExpiredOnDays: vi.fn(preferReal(real.releaseExpiredOnDays, release)),
  };
});

vi.mock('../inventory/holds.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../inventory/holds.ts')>();
  const locking = await import('../inventory/locking.ts');
  const { runTransaction } = await import('../db/tx.ts');
  const { HotelError } = await import('../core/errors.ts');
  const { eachNight } = await import('../dates/calendar.ts');
  // createHold without a client key: lock the days in date order, release expired holds, check, allocate.
  const standIn: typeof real.createHold = (deps, input) =>
    runTransaction(deps.db, async (tx) => {
      const orm = tx.orm.public;
      const plan = await orm.RatePlan.where({ id: input.ratePlanId }).include('roomType').first();
      if (!plan?.roomType) throw new HotelError('RATE_PLAN_NOT_FOUND');
      const now = deps.clock.now();
      const dates = eachNight(input.stay);
      const locked = await locking.lockInventoryDays(tx, plan.roomTypeId, dates);
      await locking.releaseExpiredOnDays(tx, locked, now);
      const days = await orm.InventoryDay.where((day) => day.id.in(locked.map((row) => row.id)))
        .orderBy((day) => day.date.asc())
        .all();
      const { rooms } = input.occupancy;
      if (
        days.length < dates.length ||
        days.some((day) => day.stopSell || day.total - day.allocated < rooms)
      ) {
        throw new HotelError('INVENTORY_UNAVAILABLE');
      }
      const expiresAt = new Date(now.getTime() + deps.settings.holdMinutes * 60_000);
      const hold = await orm.Hold.create({
        propertyId: plan.roomType.propertyId,
        roomTypeId: plan.roomTypeId,
        ratePlanId: plan.id,
        checkIn: input.stay.checkIn,
        checkOut: input.stay.checkOut,
        rooms,
        adults: input.occupancy.adults,
        children: input.occupancy.children,
        quotedTotalYen: 0,
        status: 'active',
        expiresAt,
      });
      for (const day of days) {
        await orm.InventoryDay.where({ id: day.id }).updateFirst({
          allocated: day.allocated + rooms,
        });
        await orm.NightAllocation.create({
          inventoryDayId: day.id,
          holdId: hold.id,
          date: day.date,
          rooms,
          expiresAt,
        });
      }
      return { id: hold.id } as Awaited<ReturnType<typeof real.createHold>>;
    });
  return { ...real, createHold: preferReal(real.createHold, standIn) };
});

const d = (value: string) => value as IsoDate;
const stayOf = (checkIn: string, checkOut: string): Stay => ({
  checkIn: d(checkIn),
  checkOut: d(checkOut),
});

function depsFor(db: HotelDb, now: string = FIXED_NOW): HotelDeps {
  return createHotelDeps({ db, clock: createTestClock(now) });
}

async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return error instanceof HotelError ? error.code : `not a HotelError: ${String(error)}`;
  }
}

const GUESTS = {
  lin: {
    email: 'lin.meiling@example.com',
    givenName: '美玲',
    familyName: '林',
    givenNameLatin: 'Meiling',
    familyNameLatin: 'Lin',
    phoneE164: '+886912345678',
    phoneCountry: 'TW',
    locale: 'zh-TW' as const,
  },
  emma: {
    email: 'emma.wilson@example.com',
    givenName: 'Emma',
    familyName: 'Wilson',
    givenNameLatin: 'Emma',
    familyNameLatin: 'Wilson',
    phoneE164: '+14155550123',
    phoneCountry: 'US',
    locale: 'en' as const,
  },
};

async function book(
  db: HotelDb,
  n: number,
  fixture: PropertyFixture,
  roomTypeId: string,
  stay: Stay,
  rooms = 1,
  guest: BookingFixtureInput['guest'] = GUESTS.emma,
) {
  const ratePlan = fixture.ratePlans.find(
    (plan) => plan.roomTypeId === roomTypeId && plan.refundable,
  );
  if (!ratePlan) throw new Error('fixture shape');
  const nights = eachNight(stay).length;
  const roomSubtotalYen = ratePlan.nightlyRateYen * nights * rooms;
  const taxYen = Math.floor(roomSubtotalYen / 10);
  const quote: PriceQuote = {
    version: 1,
    currency: 'JPY',
    nights,
    rooms,
    lines: [],
    roomSubtotalYen,
    feesYen: 0,
    taxableYen: roomSubtotalYen,
    taxYen,
    totalYen: roomSubtotalYen + taxYen,
    taxBasisPoints: 1000,
    taxRounding: 'floor',
  };
  const snapshot: PolicySnapshot = {
    version: 1,
    refundable: true,
    policyCode: fixture.policy.code,
    rules: fixture.policy.rules,
    timezone: 'Asia/Tokyo',
    checkIn: stay.checkIn,
    checkInTime: '15:00',
    checkInAt: hotelLocalToInstant(stay.checkIn, '15:00').toISOString(),
  };
  return insertBookingFixture(db, {
    n,
    propertyId: fixture.property.id,
    roomTypeId,
    ratePlanId: ratePlan.id,
    stay,
    occupancy: { adults: rooms, children: 0, rooms },
    guest,
    quote,
    policy: { snapshot, text: 'policy' },
    reference: `REF${String(n).padStart(7, '0')}`,
    confirmedAt: new Date(FIXED_NOW),
  });
}

describeDb('admin inventory', (database) => {
  const fixture = buildPropertyFixture({ n: 501, slug: 'inventory-stay' });
  const roomType = fixture.roomTypes[0];
  const twin = fixture.roomTypes[1];
  const ratePlan = fixture.ratePlans[0];
  let admin: VerifiedAdmin;

  beforeAll(async () => {
    const { db } = database();
    admin = await createTestAdmin();
    await insertPropertyFixture(db, fixture);
    if (!roomType || !twin) throw new Error('fixture shape');
    await insertInventory(db, [
      { roomTypeId: roomType.id, from: d('2028-03-01'), to: d('2028-03-11'), total: 2 },
      { roomTypeId: twin.id, from: d('2028-03-01'), to: d('2028-03-11'), total: 3 },
    ]);
  });

  const occupancy = (rooms: number) => ({ adults: rooms, children: 0, rooms });

  it('creates missing days, updates existing ones and keeps the field it was not given', async () => {
    const { db } = database();
    const deps = depsFor(db);
    if (!roomType) throw new Error('fixture shape');
    expect(
      await setInventory(deps, admin, {
        roomTypeId: roomType.id,
        from: d('2028-03-09'),
        to: d('2028-03-14'),
        total: 4,
      }),
    ).toEqual({ createdDays: 3, updatedDays: 2 });
    expect(
      await setInventory(deps, admin, {
        roomTypeId: roomType.id,
        from: d('2028-03-12'),
        to: d('2028-03-16'),
        stopSell: true,
      }),
    ).toEqual({ createdDays: 2, updatedDays: 2 });
    const days = await getInventoryCalendar(deps, admin, {
      roomTypeId: roomType.id,
      from: d('2028-03-08'),
      to: d('2028-03-17'),
    });
    expect(
      days.map((day) => [day.date, day.exists, day.total, day.stopSell, day.available]),
    ).toEqual([
      ['2028-03-08', true, 2, false, 2],
      ['2028-03-09', true, 4, false, 4],
      ['2028-03-10', true, 4, false, 4],
      ['2028-03-11', true, 4, false, 4],
      ['2028-03-12', true, 4, true, 0],
      ['2028-03-13', true, 4, true, 0],
      ['2028-03-14', true, 0, true, 0],
      ['2028-03-15', true, 0, true, 0],
      ['2028-03-16', false, 0, false, 0],
    ]);
  });

  it('locks the days in date order, then releases expired holds on them, before updating', async () => {
    const { db } = database();
    if (!roomType) throw new Error('fixture shape');
    vi.mocked(lockInventoryDays).mockClear();
    vi.mocked(releaseExpiredOnDays).mockClear();
    await setInventory(depsFor(db), admin, {
      roomTypeId: roomType.id,
      from: d('2028-03-01'),
      to: d('2028-03-04'),
      total: 2,
    });
    expect(vi.mocked(lockInventoryDays).mock.calls.map(([, id, dates]) => [id, dates])).toEqual([
      [roomType.id, ['2028-03-01', '2028-03-02', '2028-03-03']],
    ]);
    const locked = await vi.mocked(lockInventoryDays).mock.results[0]?.value;
    expect(vi.mocked(releaseExpiredOnDays).mock.calls[0]?.[1]).toEqual(locked);
    expect(vi.mocked(releaseExpiredOnDays).mock.calls[0]?.[2]).toEqual(new Date(FIXED_NOW));
    expect(vi.mocked(lockInventoryDays).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(releaseExpiredOnDays).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('refuses a total below the rooms held or booked, and ignores expired holds', async () => {
    const { db } = database();
    const deps = depsFor(db);
    if (!roomType || !ratePlan) throw new Error('fixture shape');
    const stay = stayOf('2028-03-05', '2028-03-08');
    const hold = await createHold(deps, {
      ratePlanId: ratePlan.id,
      stay,
      occupancy: occupancy(2),
      clientKey: null,
    });
    const lower = { roomTypeId: roomType.id, from: d('2028-03-04'), to: d('2028-03-09'), total: 1 };
    const refused = await setInventory(deps, admin, lower).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      code: 'INVENTORY_BELOW_ALLOCATED',
      details: { roomTypeId: roomType.id, total: 1 },
    });
    const unchanged = await getInventoryCalendar(deps, admin, {
      roomTypeId: roomType.id,
      from: d('2028-03-04'),
      to: d('2028-03-09'),
    });
    expect(unchanged.map((day) => day.total)).toEqual([2, 2, 2, 2, 2]);
    expect(unchanged.map((day) => day.heldRooms)).toEqual([0, 2, 2, 2, 0]);

    await expireHoldNow(db, hold.id, new Date(FIXED_NOW));
    expect(await setInventory(deps, admin, { ...lower, total: 0 })).toEqual({
      createdDays: 0,
      updatedDays: 5,
    });
    const rows = await db.orm.public.NightAllocation.where({ holdId: hold.id }).all();
    expect(rows.every((row) => row.releasedAt?.getTime() === Date.parse(FIXED_NOW))).toBe(true);
    const days = await db.orm.public.InventoryDay.where({ roomTypeId: roomType.id })
      .where((day) => day.date.gte(d('2028-03-05')))
      .where((day) => day.date.lt(d('2028-03-08')))
      .all();
    expect(days.map((day) => [day.total, day.allocated])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('puts no missing night on sale when it refuses the change', async () => {
    const { db } = database();
    const deps = depsFor(db);
    const other = buildPropertyFixture({ n: 504, slug: 'refused-stay' });
    const [room] = other.roomTypes;
    const [plan] = other.ratePlans;
    if (!room || !plan) throw new Error('fixture shape');
    await insertPropertyFixture(db, other);
    await insertInventory(db, {
      roomTypeId: room.id,
      from: d('2028-03-01'),
      to: d('2028-03-04'),
      total: 2,
    });
    await createHold(deps, {
      ratePlanId: plan.id,
      stay: stayOf('2028-03-01', '2028-03-03'),
      occupancy: occupancy(2),
      clientKey: null,
    });
    const change = { roomTypeId: room.id, from: d('2028-03-01'), to: d('2028-03-08'), total: 1 };
    expect(await codeOf(() => setInventory(deps, admin, change))).toBe('INVENTORY_BELOW_ALLOCATED');
    const days = await getInventoryCalendar(deps, admin, change);
    expect(days.map((day) => [day.date, day.total, day.available])).toEqual([
      ['2028-03-01', 2, 0],
      ['2028-03-02', 2, 0],
      ['2028-03-03', 2, 2],
      ['2028-03-04', 0, 0],
      ['2028-03-05', 0, 0],
      ['2028-03-06', 0, 0],
      ['2028-03-07', 0, 0],
    ]);
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('never releases booked rooms', async () => {
    const { db } = database();
    if (!twin) throw new Error('fixture shape');
    await book(db, 5011, fixture, twin.id, stayOf('2028-03-02', '2028-03-04'), 2);
    const later = depsFor(db, '2028-03-10T00:00:00.000Z');
    expect(
      await codeOf(() =>
        setInventory(later, admin, {
          roomTypeId: twin.id,
          from: d('2028-03-01'),
          to: d('2028-03-05'),
          total: 1,
        }),
      ),
    ).toBe('INVENTORY_BELOW_ALLOCATED');
    expect(
      await setInventory(later, admin, {
        roomTypeId: twin.id,
        from: d('2028-03-01'),
        to: d('2028-03-05'),
        total: 2,
      }),
    ).toEqual({ createdDays: 0, updatedDays: 4 });
    expect(await findInventoryDrift(db)).toEqual([]);
  });

  it('reports held and booked rooms per night, without expired holds', async () => {
    const { db } = database();
    const deps = depsFor(db);
    const other = buildPropertyFixture({ n: 502, slug: 'calendar-admin' });
    const [room] = other.roomTypes;
    const [plan] = other.ratePlans;
    if (!room || !plan) throw new Error('fixture shape');
    await insertPropertyFixture(db, other);
    await insertInventory(db, {
      roomTypeId: room.id,
      from: d('2028-03-01'),
      to: d('2028-03-04'),
      total: 4,
    });
    await book(db, 5021, other, room.id, stayOf('2028-03-01', '2028-03-03'), 1);
    await createHold(deps, {
      ratePlanId: plan.id,
      stay: stayOf('2028-03-02', '2028-03-04'),
      occupancy: occupancy(2),
      clientKey: null,
    });
    await setInventory(deps, admin, {
      roomTypeId: room.id,
      from: d('2028-03-03'),
      to: d('2028-03-04'),
      stopSell: true,
    });
    const gone = await createHold(deps, {
      ratePlanId: plan.id,
      stay: stayOf('2028-03-01', '2028-03-02'),
      occupancy: occupancy(1),
      clientKey: null,
    });
    await expireHoldNow(db, gone.id, new Date(FIXED_NOW));
    const days = await getInventoryCalendar(deps, admin, {
      roomTypeId: room.id,
      from: d('2028-02-29'),
      to: d('2028-03-04'),
    });
    expect(days).toEqual([
      {
        date: '2028-02-29',
        exists: false,
        total: 0,
        heldRooms: 0,
        bookedRooms: 0,
        available: 0,
        stopSell: false,
      },
      {
        date: '2028-03-01',
        exists: true,
        total: 4,
        heldRooms: 0,
        bookedRooms: 1,
        available: 3,
        stopSell: false,
      },
      {
        date: '2028-03-02',
        exists: true,
        total: 4,
        heldRooms: 2,
        bookedRooms: 1,
        available: 1,
        stopSell: false,
      },
      {
        date: '2028-03-03',
        exists: true,
        total: 4,
        heldRooms: 2,
        bookedRooms: 0,
        available: 0,
        stopSell: true,
      },
    ]);
  });

  it('validates the room type, the range and the values', async () => {
    const deps = depsFor(database().db);
    if (!roomType) throw new Error('fixture shape');
    const base = { roomTypeId: roomType.id, from: d('2028-03-01'), to: d('2028-03-02') };
    for (const roomTypeId of ['nope', fixtureId('roomType', 999_999)]) {
      expect(await codeOf(() => setInventory(deps, admin, { ...base, roomTypeId, total: 1 }))).toBe(
        'ROOM_TYPE_NOT_FOUND',
      );
      expect(await codeOf(() => getInventoryCalendar(deps, admin, { ...base, roomTypeId }))).toBe(
        'ROOM_TYPE_NOT_FOUND',
      );
    }
    for (const input of [
      { ...base },
      { ...base, total: -1 },
      { ...base, total: 1.5 },
      { ...base, total: 10_001 },
      { ...base, stopSell: 'yes' as never },
      { ...base, to: d('2028-03-01'), total: 1 },
      { ...base, to: addDays(d('2028-03-01'), 732), total: 1 },
    ]) {
      expect(await codeOf(() => setInventory(deps, admin, input))).toBe('VALIDATION_FAILED');
    }
    expect(
      await codeOf(() =>
        setInventory(deps, admin, { ...base, to: addDays(d('2028-03-01'), 731), total: 2 }),
      ),
    ).toBeNull();
    expect(
      await codeOf(() => setInventory(deps, admin, { ...base, from: d('2027-02-29'), total: 1 })),
    ).toBe('DATE_INVALID');
    expect(
      await codeOf(() =>
        getInventoryCalendar(deps, admin, { ...base, to: addDays(d('2028-03-01'), 367) }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('runs against createHold on overlapping days without a deadlock or an oversell', async () => {
    const { db } = database();
    const busy = buildPropertyFixture({ n: 503, slug: 'busy-stay' });
    const [room] = busy.roomTypes;
    const [plan] = busy.ratePlans;
    if (!room || !plan) throw new Error('fixture shape');
    await insertPropertyFixture(db, busy);
    await insertInventory(db, {
      roomTypeId: room.id,
      from: d('2028-03-01'),
      to: d('2028-03-15'),
      total: 3,
    });
    let deadlocks = 0;
    const counting = new Proxy(db, {
      get(target, key, receiver) {
        if (key !== 'transaction') return Reflect.get(target, key, receiver);
        return async (run: Parameters<HotelDb['transaction']>[0]) => {
          try {
            return await target.transaction(run);
          } catch (error) {
            if (sqlStateOf(error) === DEADLOCK_DETECTED) deadlocks += 1;
            throw error;
          }
        };
      },
    });
    const deps = depsFor(counting);
    const holds = Array.from({ length: 12 }, (_, i) =>
      createHold(deps, {
        ratePlanId: plan.id,
        stay: stayOf(addDays(d('2028-03-01'), i % 6), addDays(d('2028-03-05'), i % 6)),
        occupancy: occupancy(1),
        clientKey: null,
      }),
    );
    const updates = Array.from({ length: 12 }, (_, i) =>
      setInventory(deps, admin, {
        roomTypeId: room.id,
        from: addDays(d('2028-03-01'), i % 4),
        to: addDays(d('2028-03-12'), i % 3),
        total: 2 + (i % 3),
      }),
    );
    const results = await Promise.allSettled([...holds, ...updates]);
    const codes = results.map((result) =>
      result.status === 'fulfilled'
        ? 'ok'
        : result.reason instanceof HotelError
          ? result.reason.code
          : String(result.reason),
    );
    expect(
      codes.filter(
        (code) => !['ok', 'INVENTORY_UNAVAILABLE', 'INVENTORY_BELOW_ALLOCATED'].includes(code),
      ),
    ).toEqual([]);
    expect(deadlocks).toBe(0);
    expect(codes.slice(0, 12)).toContain('ok');
    expect(codes.slice(12)).toContain('ok');
    const days = await db.orm.public.InventoryDay.where({ roomTypeId: room.id }).all();
    expect(days.every((day) => day.allocated <= day.total)).toBe(true);
    expect(await findInventoryDrift(db)).toEqual([]);
  });
});

describeDb('admin lists', (database) => {
  const first = buildPropertyFixture({
    n: 601,
    slug: 'b-property',
    lowerTiers: [{ code: 'suite', kind: 'suite' }, 'twin'],
  });
  const second = buildPropertyFixture({ n: 602, slug: 'a-property' });
  let admin: VerifiedAdmin;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const { db } = database();
    admin = await createTestAdmin();
    for (const fixture of [first, second]) {
      await insertPropertyFixture(db, fixture);
      await insertInventory(
        db,
        fixture.roomTypes.map((room) => ({
          roomTypeId: room.id,
          from: d('2028-03-01'),
          to: d('2028-04-01'),
          total: 5,
        })),
      );
    }
    await db.orm.public.Property.where({ id: second.property.id }).updateFirst({ active: false });
    const [dk, suite] = first.roomTypes;
    const [other] = second.roomTypes;
    if (!dk || !suite || !other) throw new Error('fixture shape');
    const plans: Array<[number, PropertyFixture, string, Stay, BookingFixtureInput['guest']]> = [
      [6011, first, dk.id, stayOf('2028-03-02', '2028-03-04'), GUESTS.lin],
      [6012, first, suite.id, stayOf('2028-03-10', '2028-03-12'), GUESTS.emma],
      [6013, second, other.id, stayOf('2028-03-05', '2028-03-06'), GUESTS.emma],
      [6014, first, dk.id, stayOf('2028-03-20', '2028-03-21'), GUESTS.emma],
      [6015, first, suite.id, stayOf('2028-03-25', '2028-03-27'), GUESTS.lin],
    ];
    for (const [n, fixture, roomTypeId, stay, guest] of plans) {
      ids[n] = (await book(db, n, fixture, roomTypeId, stay, 1, guest)).bookingId;
    }
    await db.orm.public.Booking.where({ id: ids[6014] as string }).updateFirst({
      status: 'cancelled',
      cancelledAt: new Date(FIXED_NOW),
      cancelledBy: 'admin',
      cancellationCode: 'staff_cancelled',
    });
    await db.orm.public.Booking.where({ id: ids[6015] as string }).updateFirst({
      anonymizedAt: new Date(FIXED_NOW),
      guestGivenName: null,
      guestFamilyName: null,
      guestGivenNameLatin: null,
      guestFamilyNameLatin: null,
      guestEmail: null,
      guestPhoneE164: null,
    });
  });

  it('pages every booking newest first with an opaque cursor, ties broken by id', async () => {
    const { db } = database();
    const deps = depsFor(db);
    // Same-millisecond bookings straddle both page boundaries, so the cursor needs the id too.
    const instants: Array<[number, string]> = [
      [6011, '2028-02-20T00:00:00.000Z'],
      [6012, '2028-02-20T00:00:00.000Z'],
      [6013, '2028-02-20T00:00:00.000Z'],
      [6014, '2028-02-21T00:00:00.000Z'],
      [6015, '2028-02-20T00:00:00.000Z'],
    ];
    for (const [n, at] of instants) {
      await db.orm.public.Booking.where({ id: ids[n] as string }).updateFirst({
        createdAt: new Date(at),
      });
    }
    const newestFirst = instants
      .map(([n, at]) => ({ id: ids[n] as string, at }))
      .sort((a, b) => compareText(b.at, a.at) || compareText(b.id, a.id))
      .map((entry) => entry.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await listBookingsForAdmin(deps, admin, { limit: 2, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
      if (page.items.length < 2) expect(cursor).toBeNull();
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(newestFirst);
    const all = await listBookingsForAdmin(deps, admin, {});
    expect(all.items.map((item) => item.id)).toEqual(seen);
    expect(all.nextCursor).toBeNull();
    const created = all.items.map((item) => item.createdAt.getTime());
    expect([...created].sort((a, b) => b - a)).toEqual(created);
    const exact = await listBookingsForAdmin(deps, admin, { limit: 5 });
    expect(exact.nextCursor).toBeNull();
  });

  it('filters by property, status, check-in range and reference or email', async () => {
    const deps = depsFor(database().db);
    const refs = async (filter: Parameters<typeof listBookingsForAdmin>[2]) =>
      (await listBookingsForAdmin(deps, admin, filter)).items.map((item) => item.reference).sort();
    expect(await refs({ propertyId: second.property.id })).toEqual(['REF0006013']);
    expect(await refs({ statuses: ['cancelled'] })).toEqual(['REF0006014']);
    expect(
      await refs({ statuses: ['confirmed', 'cancelled'], propertyId: first.property.id }),
    ).toHaveLength(4);
    expect(await refs({ statuses: [] })).toHaveLength(5);
    expect(await refs({ checkInFrom: d('2028-03-05'), checkInTo: d('2028-03-20') })).toEqual([
      'REF0006012',
      'REF0006013',
    ]);
    expect(await refs({ search: ' ref0006012 ' })).toEqual(['REF0006012']);
    expect(await refs({ search: 'Lin.Meiling@Example.com' })).toEqual(['REF0006011']);
    expect(await refs({ search: 'nobody@example.com' })).toEqual([]);
    expect(await refs({ search: '   ' })).toHaveLength(5);
  });

  it('shows staff the guest by name and email, and nothing for an anonymized booking', async () => {
    const deps = depsFor(database().db);
    const rows = new Map(
      (await listBookingsForAdmin(deps, admin, {})).items.map((item) => [item.reference, item]),
    );
    expect(rows.get('REF0006011')).toMatchObject({
      guestName: '林 美玲 (Meiling Lin)',
      guestEmail: 'lin.meiling@example.com',
      propertySlug: 'b-property',
      roomTypeCode: 'double_king_room',
      checkIn: '2028-03-02',
      checkOut: '2028-03-04',
      nights: 2,
      rooms: 1,
      status: 'confirmed',
    });
    expect(rows.get('REF0006012')?.guestName).toBe('Emma Wilson');
    expect(rows.get('REF0006015')).toMatchObject({ guestName: null, guestEmail: null });
    const row = rows.get('REF0006012');
    expect(row?.totalYen).toBe(row?.paidYen);
  });

  it('refuses a bad filter', async () => {
    const deps = depsFor(database().db);
    for (const filter of [
      { limit: 0 },
      { limit: 201 },
      { cursor: 'not-a-cursor' },
      { cursor: Buffer.from('2028-01-01T00:00:00.000Z|nope').toString('base64url') },
      { statuses: ['lost' as never] },
      { propertyId: 'nope' },
      { checkInFrom: d('2027-02-29') },
      { search: 'REF\u00000006011' },
    ]) {
      expect(await codeOf(() => listBookingsForAdmin(deps, admin, filter))).toBe(
        'VALIDATION_FAILED',
      );
    }
  });

  it('lists every property by slug with its room types top tier first', async () => {
    const list = await listPropertiesForAdmin(depsFor(database().db), admin);
    expect(list.map((row) => row.slug)).toEqual(['a-property', 'b-property']);
    expect(list[1]?.roomTypes.map((room) => [room.tierRank, room.tierKind, room.code])).toEqual([
      [0, 'double_king', 'double_king_room'],
      [1, 'suite', 'suite_room'],
      [2, 'standard', 'twin_room'],
    ]);
    expect(list[1]?.name).toEqual(first.property.name);
  });
});

describe('admin services', () => {
  it('need a verified admin', () => {
    // @ts-expect-error a principal that did not pass requireAdmin is refused by the compiler
    const call = () => listPropertiesForAdmin({} as HotelDeps, { id: 'x', displayName: 'x' });
    expect(typeof call).toBe('function');
  });
});
