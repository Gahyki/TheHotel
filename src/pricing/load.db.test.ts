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
    'zh-CN': '住宿税',
    'zh-TW': '住宿稅',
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
            { ratePlanId: flex.id, date: d('2028-02-29'), nightlyRate: 42_000 },
            { ratePlanId: flex.id, date: d('2028-03-01'), nightlyRate: 1 },
            { ratePlanId: nonRefundable.id, date: d('2028-02-28'), nightlyRate: 2 },
          ],
        });
        await tx.orm.public.PropertyFee.create({
          propertyId,
          code: 'accommodation_tax',
          name: lodgingTaxName,
          kind: 'per_guest_night',
          amount: 200,
          taxable: false,
        });
        await tx.orm.public.PropertyFee.create({
          propertyId: other.property.id,
          code: 'other_fee',
          name: sameText('Not ours'),
          kind: 'per_stay',
          amount: 9_999,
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
      currency: 'USD',
      nights: 2,
      rooms: 2,
      lines: [
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-28',
          quantity: 2,
          unitAmount: 30_000,
          amount: 60_000,
          taxable: true,
        },
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-29',
          quantity: 2,
          unitAmount: 42_000,
          amount: 84_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'accommodation_tax',
          name: lodgingTaxName,
          date: null,
          quantity: 8,
          unitAmount: 200,
          amount: 1_600,
          taxable: false,
        },
        {
          kind: 'fee',
          code: 'cleaning',
          name: sameText('Cleaning fee'),
          date: null,
          quantity: 1,
          unitAmount: 3_000,
          amount: 3_000,
          taxable: true,
        },
        {
          kind: 'tax',
          code: 'tax',
          name: { en: 'Tax' },
          date: null,
          quantity: 1,
          unitAmount: 14_700,
          amount: 14_700,
          taxable: false,
        },
      ],
      roomSubtotal: 144_000,
      feeTotal: 4_600,
      taxableAmount: 147_000,
      taxAmount: 14_700,
      total: 163_300,
      taxName: { en: 'Tax' },
      taxBasisPoints: 1_000,
      taxIncluded: false,
      taxRounding: 'half_up',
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
      { date: '2028-02-28', rate: 2 },
      { date: '2028-02-29', rate: nonRefundable.nightlyRate },
    ]);
    expect(input.fees.map((fee) => fee.code)).toEqual(['accommodation_tax', 'cleaning']);
    expect(input.stay).toEqual(stay);
  });

  it("reads the property's currency and tax rule: rate, entry, rounding and name", async () => {
    await setUp();
    const { db } = database();
    const roomType = fixture.roomTypes[1];
    const plan = fixture.ratePlans.find((p) => p.roomTypeId === roomType?.id && p.refundable);
    if (!plan) throw new Error('fixture shape');
    await db.orm.public.Property.where({ id: other.property.id }).updateFirst({
      taxBasisPoints: 800,
    });
    const otherPlan = other.ratePlans[0];
    if (!otherPlan) throw new Error('fixture shape');
    const quote = await quoteRatePlan(db, {
      ratePlanId: otherPlan.id,
      stay: { checkIn: d('2028-02-29'), checkOut: d('2028-03-01') },
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    // 30,000 room + 3,000 cleaning + 9,999 other_fee, at 8%: 3,439.92, the half rounded up.
    expect(quote.taxableAmount).toBe(42_999);
    expect(quote.taxBasisPoints).toBe(800);
    expect(quote.taxAmount).toBe(3_440);
    expect(quote.total).toBe(46_439);
    await db.orm.public.Property.where({ id: other.property.id }).updateFirst({
      taxRounding: 'floor',
    });
    const down = await quoteRatePlan(db, {
      ratePlanId: otherPlan.id,
      stay: { checkIn: d('2028-02-29'), checkOut: d('2028-03-01') },
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    expect(down).toMatchObject({ taxAmount: 3_439, total: 46_438, taxRounding: 'floor' });
    const ours = await quoteRatePlan(db, {
      ratePlanId: plan.id,
      stay: { checkIn: d('2028-03-02'), checkOut: d('2028-03-03') },
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    expect(ours.taxBasisPoints).toBe(1_000);
    expect(ours.roomSubtotal).toBe(plan.nightlyRate);

    await db.orm.public.Property.where({ id: other.property.id }).updateFirst({
      currency: 'KWD',
      taxName: { en: 'VAT', ar: 'ضريبة القيمة المضافة' },
      pricesIncludeTax: true,
      taxRounding: 'ceil',
    });
    const inclusive = await quoteRatePlan(db, {
      ratePlanId: otherPlan.id,
      stay: { checkIn: d('2028-02-29'), checkOut: d('2028-03-01') },
      occupancy: { adults: 1, children: 0, rooms: 1 },
    });
    // The same prices now include 8%: 42,999 x 800 / 10,800 = 3,185.1, rounded up.
    expect(inclusive).toMatchObject({
      currency: 'KWD',
      taxableAmount: 42_999,
      taxAmount: 3_186,
      total: 42_999,
      taxIncluded: true,
      taxRounding: 'ceil',
      taxName: { en: 'VAT', ar: 'ضريبة القيمة المضافة' },
    });
    expect(inclusive.lines.at(-1)).toMatchObject({ kind: 'tax', name: inclusive.taxName });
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
