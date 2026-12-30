import { expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import { insertPropertyContent } from '../testing/content.ts';
import { buildPropertyFixture, insertPropertyFixture, sameText } from '../testing/fixtures.ts';
import { describeDb } from '../testing/vitest.ts';
import { loadQuoteInput, quoteRatePlan } from './load.ts';

const d = (value: string) => value as IsoDate;

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof HotelError ? error.code : String(error);
  }
  return undefined;
}

describeDb('quoteRatePlan', (database) => {
  const fixture = buildPropertyFixture({ n: 41 });
  const other = buildPropertyFixture({ n: 42, slug: 'other-property' });
  const [flex, nonRefundable] = fixture.ratePlans;
  const propertyId = fixture.property.id;
  const stay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') };
  const lodgingTaxName = {
    en: 'Accommodation tax',
    ja: '宿泊税',
    zhCN: '住宿税',
    zhTW: '住宿稅',
    ko: '숙박세',
  };
  let ready: Promise<void> | undefined;

  function setUp(): Promise<void> {
    ready ??= (async () => {
      const { db } = database();
      if (!flex || !nonRefundable) throw new Error('fixture shape');
      await db.transaction(async (tx) => {
        await insertPropertyFixture(tx, fixture);
        await insertPropertyFixture(tx, other);
        await insertPropertyContent(tx, {
          propertyId,
          rateDays: [
            { ratePlanId: flex.id, date: d('2028-02-29'), nightlyRateYen: 42_000 },
            { ratePlanId: flex.id, date: d('2028-03-01'), nightlyRateYen: 1 },
            { ratePlanId: nonRefundable.id, date: d('2028-02-28'), nightlyRateYen: 2 },
          ],
        });
        await tx.orm.public.PropertyFee.create({
          propertyId,
          code: 'accommodation_tax',
          name: lodgingTaxName,
          kind: 'per_guest_night',
          amountYen: 200,
          taxable: false,
        });
        await tx.orm.public.PropertyFee.create({
          propertyId: other.property.id,
          code: 'other_fee',
          name: sameText('Not ours'),
          kind: 'per_stay',
          amountYen: 9_999,
          taxable: true,
        });
      });
    })();
    return ready;
  }

  it('prices a stay across 2028-02-29 with its RateDay override, the fees and the tax rate', async () => {
    await setUp();
    const { db } = database();
    if (!flex) throw new Error('fixture shape');
    const quote = await quoteRatePlan(db, {
      ratePlanId: flex.id,
      stay,
      occupancy: { adults: 3, children: 1, rooms: 2 },
    });
    expect(quote).toEqual({
      version: 1,
      currency: 'JPY',
      nights: 2,
      rooms: 2,
      lines: [
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-28',
          quantity: 2,
          unitYen: 30_000,
          amountYen: 60_000,
          taxable: true,
        },
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-29',
          quantity: 2,
          unitYen: 42_000,
          amountYen: 84_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'accommodation_tax',
          name: lodgingTaxName,
          date: null,
          quantity: 8,
          unitYen: 200,
          amountYen: 1_600,
          taxable: false,
        },
        {
          kind: 'fee',
          code: 'cleaning',
          name: sameText('Cleaning fee'),
          date: null,
          quantity: 1,
          unitYen: 3_000,
          amountYen: 3_000,
          taxable: true,
        },
        {
          kind: 'consumption_tax',
          code: 'consumption_tax',
          name: null,
          date: null,
          quantity: 1,
          unitYen: 14_700,
          amountYen: 14_700,
          taxable: false,
        },
      ],
      roomSubtotalYen: 144_000,
      feesYen: 4_600,
      taxableYen: 147_000,
      taxYen: 14_700,
      totalYen: 163_300,
      taxBasisPoints: 1_000,
      taxRounding: 'floor',
    });
  });

  it("uses only the plan's own rate days", async () => {
    await setUp();
    const { db } = database();
    if (!nonRefundable) throw new Error('fixture shape');
    const input = await loadQuoteInput(db, {
      ratePlanId: nonRefundable.id,
      stay,
      occupancy: { adults: 2, children: 0, rooms: 1 },
    });
    expect(input.nightlyRates).toEqual([
      { date: '2028-02-28', rateYen: 2 },
      { date: '2028-02-29', rateYen: nonRefundable.nightlyRateYen },
    ]);
    expect(input.fees.map((fee) => fee.code)).toEqual(['accommodation_tax', 'cleaning']);
    expect(input.stay).toEqual(stay);
  });

  it("reads the property's consumption tax rate", async () => {
    await setUp();
    const { db } = database();
    const roomType = fixture.roomTypes[1];
    const plan = fixture.ratePlans.find((p) => p.roomTypeId === roomType?.id && p.refundable);
    if (!plan) throw new Error('fixture shape');
    await db.orm.public.Property.where({ id: other.property.id }).updateFirst({
      consumptionTaxBasisPoints: 800,
    });
    const otherPlan = other.ratePlans[0];
    if (!otherPlan) throw new Error('fixture shape');
    const quote = await quoteRatePlan(db, {
      ratePlanId: otherPlan.id,
      stay: { checkIn: d('2028-02-29'), checkOut: d('2028-03-01') },
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    // 30,000 room + 3,000 cleaning + 9,999 other_fee, at 8%.
    expect(quote.taxableYen).toBe(42_999);
    expect(quote.taxBasisPoints).toBe(800);
    expect(quote.taxYen).toBe(3_439);
    expect(quote.totalYen).toBe(46_438);
    const ours = await quoteRatePlan(db, {
      ratePlanId: plan.id,
      stay: { checkIn: d('2028-03-02'), checkOut: d('2028-03-03') },
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    expect(ours.taxBasisPoints).toBe(1_000);
    expect(ours.roomSubtotalYen).toBe(plan.nightlyRateYen);
  });

  it('throws RATE_PLAN_NOT_FOUND for an unknown or malformed id', async () => {
    await setUp();
    const { db } = database();
    const request = { stay, occupancy: { adults: 1, children: 0, rooms: 1 } };
    expect(
      await codeOf(
        quoteRatePlan(db, { ...request, ratePlanId: '00000000-0000-4000-8fff-000000000001' }),
      ),
    ).toBe('RATE_PLAN_NOT_FOUND');
    expect(await codeOf(quoteRatePlan(db, { ...request, ratePlanId: 'not-a-uuid' }))).toBe(
      'RATE_PLAN_NOT_FOUND',
    );
  });

  it('refuses an invalid stay or occupancy before reading anything', async () => {
    await setUp();
    const { db } = database();
    if (!flex) throw new Error('fixture shape');
    const occupancy = { adults: 1, children: 0, rooms: 1 };
    expect(
      await codeOf(
        loadQuoteInput(db, {
          ratePlanId: flex.id,
          stay: { checkIn: d('2027-02-28'), checkOut: d('2027-02-29') },
          occupancy,
        }),
      ),
    ).toBe('DATE_INVALID');
    expect(
      await codeOf(
        loadQuoteInput(db, {
          ratePlanId: 'not-a-uuid',
          stay,
          occupancy: { adults: 1, children: 0, rooms: 0 },
        }),
      ),
    ).toBe('OCCUPANCY_INVALID');
  });
});
