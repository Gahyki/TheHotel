import { beforeAll, expect, it, vi } from 'vitest';
import { createHotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import { assertTierLadder } from '../core/tiers.ts';
import { addDays, assertBookableStay } from '../dates/calendar.ts';
import { getAvailability } from '../inventory/availability.ts';
import { listProperties } from '../search/list.ts';
import { searchProperties } from '../search/search.ts';
import { findInventoryDrift } from './bookings.ts';
import { createTestClock } from './clock.ts';
import { type DemoSeed, seedDemoData } from './seed.ts';
import { describeDb } from './vitest.ts';

// S1 (pricing, cancellation, policy text) is built in parallel: each call goes to the real function
// and falls back to a stand-in of its contract only while the real one is still a stub.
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

vi.mock('../i18n/policy-text.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../i18n/policy-text.ts')>();
  return {
    ...real,
    renderPolicyText: preferReal(
      real.renderPolicyText,
      (snapshot, locale) =>
        `${locale}: ${snapshot.refundable ? 'refundable' : 'non-refundable'} from ${snapshot.checkInAt}`,
    ),
  };
});

vi.mock('../pricing/quote.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pricing/quote.ts')>();
  return {
    ...real,
    consumptionTax: preferReal(real.consumptionTax, (taxable: number, basisPoints: number) =>
      Math.floor((taxable * basisPoints) / 10_000),
    ),
  };
});

vi.mock('../cancellation/policy.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../cancellation/policy.ts')>();
  const { hotelLocalToInstant } = await import('../dates/calendar.ts');
  return {
    ...real,
    buildPolicySnapshot: preferReal(real.buildPolicySnapshot, (input) => ({
      version: 1 as const,
      refundable: input.refundable,
      policyCode: input.policyCode,
      rules: [...input.rules].sort((a, b) => b.hoursBeforeCheckIn - a.hoursBeforeCheckIn),
      timezone: 'Asia/Tokyo' as const,
      checkIn: input.checkIn,
      checkInTime: input.checkInTime,
      checkInAt: hotelLocalToInstant(input.checkIn, input.checkInTime).toISOString(),
    })),
  };
});

vi.mock('../pricing/load.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pricing/load.ts')>();
  const { HotelError } = await import('../core/errors.ts');
  const { eachNight } = await import('../dates/calendar.ts');
  const standIn: typeof real.quoteRatePlan = async (db, { ratePlanId, stay, occupancy }) => {
    const orm = db.orm.public;
    const plan = await orm.RatePlan.where({ id: ratePlanId }).include('rateDays').first();
    if (!plan) throw new HotelError('RATE_PLAN_NOT_FOUND');
    const room = await orm.RoomType.where({ id: plan.roomTypeId }).first();
    const property = await orm.Property.where({ id: room?.propertyId ?? '' }).first();
    const fees = await orm.PropertyFee.where({ propertyId: property?.id ?? '' }).all();
    const nights = eachNight(stay);
    const guests = occupancy.adults + occupancy.children;
    const roomLines = nights.map((date) => {
      const rate =
        plan.rateDays.find((day) => day.date === date)?.nightlyRateYen ?? plan.nightlyRateYen;
      return {
        kind: 'room_night' as const,
        code: 'room',
        name: null,
        date,
        quantity: occupancy.rooms,
        unitYen: rate,
        amountYen: rate * occupancy.rooms,
        taxable: true,
      };
    });
    const feeLines = fees.map((fee) => {
      const quantity =
        fee.kind === 'per_stay'
          ? 1
          : fee.kind === 'per_night'
            ? nights.length * occupancy.rooms
            : nights.length * guests;
      return {
        kind: 'fee' as const,
        code: fee.code,
        name: fee.name,
        date: null,
        quantity,
        unitYen: fee.amountYen,
        amountYen: fee.amountYen * quantity,
        taxable: fee.taxable,
      };
    });
    const roomSubtotalYen = roomLines.reduce((sum, line) => sum + line.amountYen, 0);
    const feesYen = feeLines.reduce((sum, line) => sum + line.amountYen, 0);
    const taxableYen = [...roomLines, ...feeLines]
      .filter((l) => l.taxable)
      .reduce((s, l) => s + l.amountYen, 0);
    const taxBasisPoints = property?.consumptionTaxBasisPoints ?? 1000;
    const taxYen = Math.floor((taxableYen * taxBasisPoints) / 10_000);
    return {
      version: 1,
      currency: 'JPY',
      nights: nights.length,
      rooms: occupancy.rooms,
      lines: [
        ...roomLines,
        ...feeLines,
        {
          kind: 'consumption_tax',
          code: 'consumption_tax',
          name: null,
          date: null,
          quantity: 1,
          unitYen: taxYen,
          amountYen: taxYen,
          taxable: false,
        },
      ],
      roomSubtotalYen,
      feesYen,
      taxableYen,
      taxYen,
      totalYen: roomSubtotalYen + feesYen + taxYen,
      taxBasisPoints,
      taxRounding: 'floor',
    };
  };
  return { ...real, quoteRatePlan: preferReal(real.quoteRatePlan, standIn) };
});

const SEASON = '2026-12-29T03:00:00.000Z';

describeDb('seedDemoData', (database) => {
  const clock = createTestClock(SEASON);
  let seed: DemoSeed;

  beforeAll(async () => {
    seed = await seedDemoData(database().db, { clock });
  });

  it('loads into an empty database with sound tier ladders and no inventory drift', async () => {
    const { db } = database();
    const orm = db.orm.public;
    expect(seed.today).toBe('2026-12-29');
    expect(seed.leapDay).toBe('2028-02-29');
    const properties = await orm.Property.include('tiers').all();
    expect(properties).toHaveLength(seed.properties.length);
    for (const property of properties) expect(() => assertTierLadder(property.tiers)).not.toThrow();
    expect(await findInventoryDrift(db)).toEqual([]);
    expect(await orm.Booking.where({ status: 'confirmed' }).all()).toHaveLength(
      seed.bookings.length,
    );
    const reviews = await orm.Review.all();
    expect(reviews.length).toBeGreaterThan(0);
    expect(reviews.every((review) => review.source === 'sample')).toBe(true);
    expect((await orm.RateDay.all()).length).toBeGreaterThan(0);
    expect((await orm.NearbyPlace.all()).length).toBeGreaterThan(0);
    const bookings = await orm.Booking.all();
    for (const booking of bookings) {
      expect(booking.totalYen).toBe(booking.roomSubtotalYen + booking.feesYen + booking.taxYen);
      expect(booking.policyText.length).toBeGreaterThan(0);
      expect(booking.policyLocale).toBe(booking.locale);
    }
  });

  it('keeps a stay across 29 February 2028 bookable from 2026-12-29 under the defaults', async () => {
    const deps = createHotelDeps({ db: database().db, clock });
    const leapStay = seed.leapStay;
    if (!leapStay) throw new Error('expected a leap stay');
    expect(() =>
      assertBookableStay(leapStay, { now: clock.now(), settings: deps.settings }),
    ).not.toThrow();
    const roomTypeIds = seed.properties.flatMap((property) =>
      property.roomTypes.map((room) => room.id),
    );
    const availability = await getAvailability(deps, { roomTypeIds, stay: leapStay });
    expect(availability.every((entry) => entry.availableRooms > 0)).toBe(true);
    const result = await searchProperties(deps, {
      stay: leapStay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    expect(result.hits.map((hit) => hit.slug)).toEqual(
      seed.properties.map((property) => property.property.slug),
    );
    expect(result.hits[0]?.offers[0]?.tier.kind).toBe('double_king');
  });

  it('has same-day rooms and fully booked nights that search leaves out', async () => {
    const deps = createHotelDeps({ db: database().db, clock });
    const sameDay = await searchProperties(deps, {
      stay: { checkIn: seed.today, checkOut: addDays(seed.today, 1) },
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    expect(sameDay.hits).toHaveLength(seed.properties.length);
    for (const entry of seed.fullyBooked) {
      const [availability] = await getAvailability(deps, {
        roomTypeIds: [entry.roomTypeId],
        stay: entry.stay,
      });
      expect(availability?.availableRooms).toBe(0);
    }
    const soldOut = seed.fullyBooked.at(-1);
    if (!soldOut) throw new Error('expected a sold-out stay');
    const result = await searchProperties(deps, {
      stay: soldOut.stay,
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    expect(result.hits.map((hit) => hit.propertyId)).not.toContain(soldOut.propertyId);
    expect(result.hits.length).toBe(seed.properties.length - 1);
    const list = await listProperties(deps);
    expect(list.rating?.includesSamples).toBe(true);
    expect(
      list.properties.every((property) => property.photo?.src.startsWith('/demo/photos/')),
    ).toBe(true);
  });

  it('refuses to seed a database that already has properties', async () => {
    const error = await seedDemoData(database().db, { clock }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HotelError);
    expect((error as HotelError).code).toBe('CONFLICT');
  });
});

describeDb('seedDemoData after the leap day', (database) => {
  it('seeds no leap stay once the next 29 February is beyond the 540-day horizon', async () => {
    const { db } = database();
    const seed = await seedDemoData(db, { clock: createTestClock('2028-03-01T03:00:00.000Z') });
    expect(seed.leapDay).toBeNull();
    expect(seed.leapStay).toBeNull();
    expect(await findInventoryDrift(db)).toEqual([]);
    const bookings = await db.orm.public.Booking.all();
    expect(bookings).toHaveLength(seed.bookings.length);
    expect(
      bookings.some(
        (booking) => booking.checkIn <= '2028-02-29' && booking.checkOut > '2028-02-29',
      ),
    ).toBe(false);
  });
});
