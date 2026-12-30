import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, LocalizedText, TaxRule } from '../core/types.ts';
import { computeTax, quoteStay } from './quote.ts';
import type { FeeRule, QuoteInput } from './types.ts';

const d = (value: string) => value as IsoDate;

function text(en: string): LocalizedText {
  return { en, ja: `${en} (ja)`, 'zh-CN': `${en} (zh-CN)` };
}

const TAX: TaxRule = { name: text('Tax'), basisPoints: 1_000, included: false, rounding: 'floor' };
const added = (basisPoints: number, rounding: TaxRule['rounding'] = 'floor') => ({
  basisPoints,
  included: false,
  rounding,
});
const included = (basisPoints: number, rounding: TaxRule['rounding'] = 'floor') => ({
  basisPoints,
  included: true,
  rounding,
});

const cleaning: FeeRule = {
  code: 'cleaning',
  name: text('Cleaning fee'),
  kind: 'per_stay',
  amount: 3_000,
  taxable: true,
};
const service: FeeRule = {
  code: 'service',
  name: text('Service fee'),
  kind: 'per_night',
  amount: 500,
  taxable: true,
};
const lodgingTax: FeeRule = {
  code: 'lodging_tax',
  name: text('Accommodation tax'),
  kind: 'per_guest_night',
  amount: 200,
  taxable: false,
};

function input(overrides: Partial<QuoteInput> = {}): QuoteInput {
  return {
    stay: { checkIn: d('2028-02-27'), checkOut: d('2028-03-01') },
    occupancy: { adults: 2, children: 1, rooms: 2 },
    nightlyRates: [
      { date: d('2028-02-27'), rate: 20_000 },
      { date: d('2028-02-28'), rate: 20_000 },
      { date: d('2028-02-29'), rate: 25_000 },
    ],
    fees: [cleaning, service, lodgingTax],
    currency: 'USD',
    tax: TAX,
    ...overrides,
  };
}

function thrown(fn: () => unknown): HotelError {
  try {
    fn();
  } catch (error) {
    if (error instanceof HotelError) return error;
    throw error;
  }
  throw new Error('expected a HotelError');
}

describe('computeTax', () => {
  it('adds tax on top, rounded down to the minor unit by default', () => {
    expect(computeTax(1_999, added(1_000))).toBe(199);
    expect(computeTax(9, added(1_000))).toBe(0);
    expect(computeTax(10, added(1_000))).toBe(1);
    expect(computeTax(12_345, added(1_000))).toBe(1_234);
    expect(computeTax(12_345, added(800))).toBe(987);
    expect(computeTax(12_345, added(0))).toBe(0);
    expect(computeTax(12_345, added(10_000))).toBe(12_345);
  });

  it('rounds half up or up when the property says so', () => {
    // 8.75% of 1,234 is 107.975; of 1,240 it is 108.5 exactly.
    expect(computeTax(1_234, added(875, 'floor'))).toBe(107);
    expect(computeTax(1_234, added(875, 'half_up'))).toBe(108);
    expect(computeTax(1_240, added(875, 'half_up'))).toBe(109);
    expect(computeTax(1_239, added(875, 'half_up'))).toBe(108);
    expect(computeTax(1_234, added(875, 'ceil'))).toBe(108);
    expect(computeTax(1_200, added(1_000, 'ceil'))).toBe(120);
  });

  it('takes the tax out of a tax-inclusive amount: amount x bp / (10000 + bp)', () => {
    // 76,000 with 10% included: 76,000 / 11 = 6,909.09.
    expect(computeTax(76_000, included(1_000))).toBe(6_909);
    expect(computeTax(76_000, included(1_000, 'half_up'))).toBe(6_909);
    expect(computeTax(76_000, included(1_000, 'ceil'))).toBe(6_910);
    // £120.00 with 20% VAT included is £20.00 of VAT.
    expect(computeTax(12_000, included(2_000))).toBe(2_000);
    expect(computeTax(1, included(2_000, 'half_up'))).toBe(0);
    expect(computeTax(3, included(2_000, 'half_up'))).toBe(1);
    expect(computeTax(500, included(0))).toBe(0);
  });

  it('stays exact on amounts where floating point would not', () => {
    expect(computeTax(Number.MAX_SAFE_INTEGER, added(10_000))).toBe(Number.MAX_SAFE_INTEGER);
    expect(computeTax(Number.MAX_SAFE_INTEGER, added(1_000))).toBe(900_719_925_474_099);
  });

  it('refuses fractional, negative or out-of-range input', () => {
    expect(() => computeTax(100.5, added(1_000))).toThrow(RangeError);
    expect(() => computeTax(-1, added(1_000))).toThrow(RangeError);
    expect(() => computeTax(100, added(10_001))).toThrow(RangeError);
    expect(() => computeTax(100, added(99.5))).toThrow(RangeError);
    expect(() => computeTax(100, { ...added(10), rounding: 'banker' as 'floor' })).toThrow(
      RangeError,
    );
  });
});

describe('quoteStay', () => {
  it('prices rate x nights x rooms, each fee kind and tax on the taxable subtotal', () => {
    const quote = quoteStay(input());
    expect(quote).toEqual({
      version: 2,
      currency: 'USD',
      nights: 3,
      rooms: 2,
      lines: [
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-27',
          quantity: 2,
          unitAmount: 20_000,
          amount: 40_000,
          taxable: true,
        },
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-28',
          quantity: 2,
          unitAmount: 20_000,
          amount: 40_000,
          taxable: true,
        },
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-29',
          quantity: 2,
          unitAmount: 25_000,
          amount: 50_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'cleaning',
          name: cleaning.name,
          date: null,
          quantity: 1,
          unitAmount: 3_000,
          amount: 3_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'service',
          name: service.name,
          date: null,
          quantity: 6,
          unitAmount: 500,
          amount: 3_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'lodging_tax',
          name: lodgingTax.name,
          date: null,
          quantity: 9,
          unitAmount: 200,
          amount: 1_800,
          taxable: false,
        },
        {
          kind: 'tax',
          code: 'tax',
          name: TAX.name,
          date: null,
          quantity: 1,
          unitAmount: 13_600,
          amount: 13_600,
          taxable: false,
        },
      ],
      roomSubtotal: 130_000,
      feeTotal: 7_800,
      taxableAmount: 136_000,
      taxAmount: 13_600,
      total: 151_400,
      taxName: TAX.name,
      taxBasisPoints: 1_000,
      taxIncluded: false,
      taxRounding: 'floor',
    });
    const lineSum = quote.lines.reduce((sum, line) => sum + line.amount, 0);
    expect(lineSum).toBe(quote.total);
  });

  it('names fee lines with the fee name and the tax line with the tax name', () => {
    const quote = quoteStay(input());
    for (const line of quote.lines) {
      if (line.kind === 'fee') expect(line.name?.en).toMatch(/fee|tax/);
      else if (line.kind === 'tax') expect(line.name).toEqual(TAX.name);
      else expect(line.name).toBeNull();
    }
    expect(quote.lines.find((line) => line.code === 'lodging_tax')?.name).toEqual(
      text('Accommodation tax'),
    );
  });

  it('computes tax once on the subtotal, not per line', () => {
    const quote = quoteStay(
      input({
        stay: { checkIn: d('2028-02-27'), checkOut: d('2028-02-28') },
        occupancy: { adults: 1, children: 0, rooms: 1 },
        nightlyRates: [{ date: d('2028-02-27'), rate: 1_005 }],
        fees: [{ ...cleaning, amount: 1_005 }],
      }),
    );
    // Per line it would be 100 + 100; once on 2,010 it is 201.
    expect(quote.taxableAmount).toBe(2_010);
    expect(quote.taxAmount).toBe(201);
    expect(quote.total).toBe(2_211);
  });

  it('keeps a non-taxable fee out of the taxable subtotal', () => {
    const quote = quoteStay(input({ fees: [lodgingTax] }));
    expect(quote.feeTotal).toBe(1_800);
    expect(quote.taxableAmount).toBe(130_000);
    expect(quote.taxAmount).toBe(13_000);
    expect(quote.total).toBe(130_000 + 1_800 + 13_000);
  });

  it('charges a per-stay fee once whatever the rooms, and per-night fees per room-night', () => {
    const oneRoom = quoteStay(input({ occupancy: { adults: 2, children: 1, rooms: 1 } }));
    const fee = (code: string) => oneRoom.lines.find((line) => line.code === code);
    expect(fee('cleaning')?.quantity).toBe(1);
    expect(fee('service')?.quantity).toBe(3);
    expect(fee('lodging_tax')?.quantity).toBe(9);
    expect(oneRoom.roomSubtotal).toBe(65_000);
    expect(oneRoom.rooms).toBe(1);
  });

  it('uses the tax rate it is given', () => {
    const quote = quoteStay(input({ fees: [], tax: { ...TAX, basisPoints: 800 } }));
    expect(quote.taxBasisPoints).toBe(800);
    expect(quote.taxAmount).toBe(10_400);
    const free = quoteStay(input({ fees: [], tax: { ...TAX, basisPoints: 0 } }));
    expect(free.taxAmount).toBe(0);
    expect(free.lines.at(-1)).toMatchObject({ kind: 'tax', amount: 0 });
  });

  it('prices stays across 29 February 2028 and a common-year February', () => {
    const leap = quoteStay(
      input({
        stay: { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
        fees: [],
        occupancy: { adults: 1, children: 0, rooms: 1 },
      }),
    );
    expect(leap.nights).toBe(2);
    expect(leap.lines.filter((l) => l.kind === 'room_night').map((l) => l.date)).toEqual([
      '2028-02-28',
      '2028-02-29',
    ]);
    expect(leap.roomSubtotal).toBe(45_000);

    const common = quoteStay(
      input({
        stay: { checkIn: d('2027-02-28'), checkOut: d('2027-03-01') },
        nightlyRates: [{ date: d('2027-02-28'), rate: 20_000 }],
        fees: [],
        occupancy: { adults: 1, children: 0, rooms: 1 },
      }),
    );
    expect(common.nights).toBe(1);
    expect(common.total).toBe(22_000);
  });

  it('rejects 2027-02-29 in the stay or the rates', () => {
    expect(
      thrown(() =>
        quoteStay(input({ stay: { checkIn: d('2027-02-28'), checkOut: d('2027-02-29') } })),
      ).code,
    ).toBe('DATE_INVALID');
    expect(
      thrown(() =>
        quoteStay(input({ stay: { checkIn: d('2027-02-29'), checkOut: d('2027-03-02') } })),
      ).code,
    ).toBe('DATE_INVALID');
    const rates = thrown(() =>
      quoteStay(
        input({
          stay: { checkIn: d('2027-02-28'), checkOut: d('2027-03-01') },
          nightlyRates: [
            { date: d('2027-02-28'), rate: 20_000 },
            { date: d('2027-02-29'), rate: 20_000 },
          ],
        }),
      ),
    );
    expect(rates.code).toBe('VALIDATION_FAILED');
    expect(rates.details.issues).toEqual([{ path: 'nightlyRates.1.date', code: 'DATE_INVALID' }]);
  });

  it('throws RATE_NOT_AVAILABLE naming every night without a rate', () => {
    const error = thrown(() =>
      quoteStay(input({ nightlyRates: [{ date: d('2028-02-28'), rate: 20_000 }] })),
    );
    expect(error.code).toBe('RATE_NOT_AVAILABLE');
    expect(error.details.dates).toEqual(['2028-02-27', '2028-02-29']);
    expect(thrown(() => quoteStay(input({ nightlyRates: [] }))).code).toBe('RATE_NOT_AVAILABLE');
  });

  it('ignores rates for dates outside the stay', () => {
    const quote = quoteStay(
      input({
        nightlyRates: [
          ...input().nightlyRates,
          { date: d('2028-02-26'), rate: 1 },
          { date: d('2028-03-01'), rate: 1 },
        ],
      }),
    );
    expect(quote.roomSubtotal).toBe(130_000);
    expect(quote.lines.filter((line) => line.kind === 'room_night')).toHaveLength(3);
  });

  it('refuses a stay that does not end after it starts', () => {
    const error = thrown(() =>
      quoteStay(input({ stay: { checkIn: d('2028-02-27'), checkOut: d('2028-02-27') } })),
    );
    expect(error.code).toBe('STAY_CHECKOUT_NOT_AFTER_CHECKIN');
  });

  it('refuses an occupancy without rooms or adults, or with fractional or negative counts', () => {
    for (const occupancy of [
      { adults: 2, children: 0, rooms: 0 },
      { adults: 0, children: 1, rooms: 1 },
      { adults: 1.5, children: 0, rooms: 1 },
      { adults: 2, children: -1, rooms: 1 },
    ]) {
      expect(thrown(() => quoteStay(input({ occupancy }))).code).toBe('OCCUPANCY_INVALID');
    }
    expect(quoteStay(input({ occupancy: { adults: 1, children: 0, rooms: 1 } })).rooms).toBe(1);
  });

  it('refuses malformed rates, fees and tax rates', () => {
    const issues = (overrides: Partial<QuoteInput>) =>
      thrown(() => quoteStay(input(overrides))).details.issues;
    const nights = input().nightlyRates;
    expect(issues({ nightlyRates: [...nights, { date: d('2028-02-28'), rate: 1 }] })).toEqual([
      { path: 'nightlyRates.3.date', code: 'VALIDATION_FAILED' },
    ]);
    expect(
      issues({ nightlyRates: [{ date: d('2028-02-27'), rate: -1 }, ...nights.slice(1)] }),
    ).toEqual([{ path: 'nightlyRates.0.rate', code: 'VALIDATION_FAILED' }]);
    expect(
      issues({ nightlyRates: [{ date: d('2028-02-27'), rate: 1.5 }, ...nights.slice(1)] }),
    ).toEqual([{ path: 'nightlyRates.0.rate', code: 'VALIDATION_FAILED' }]);
    expect(
      issues({ fees: [{ ...cleaning, kind: 'per_room' as FeeRule['kind'], amount: -5 }] }),
    ).toEqual([
      { path: 'fees.0.kind', code: 'VALIDATION_FAILED' },
      { path: 'fees.0.amount', code: 'VALIDATION_FAILED' },
    ]);
    for (const basisPoints of [-1, 10_001, 1_000.5]) {
      expect(issues({ tax: { ...TAX, basisPoints } })).toEqual([
        { path: 'tax.basisPoints', code: 'VALIDATION_FAILED' },
      ]);
    }
    expect(
      issues({ tax: { ...TAX, name: {}, included: 'yes' as never, rounding: 'up' as never } }),
    ).toEqual([
      { path: 'tax.included', code: 'VALIDATION_FAILED' },
      { path: 'tax.rounding', code: 'VALIDATION_FAILED' },
      { path: 'tax.name', code: 'VALIDATION_FAILED' },
    ]);
    for (const currency of ['usd', 'XAU', 'ABC', '']) {
      expect(issues({ currency })).toEqual([{ path: 'currency', code: 'VALIDATION_FAILED' }]);
    }
    expect(
      issues({
        occupancy: { adults: 1, children: 0, rooms: 1 },
        nightlyRates: input().nightlyRates.map((night) => ({
          ...night,
          rate: Number.MAX_SAFE_INTEGER,
        })),
      }),
    ).toEqual([{ path: 'nightlyRates', code: 'VALIDATION_FAILED' }]);
  });
});

describe('quoteStay with tax-inclusive prices', () => {
  const night = (date: string, rate: number) => ({ date: d(date), rate });
  const inclusive = (overrides: Partial<QuoteInput>) =>
    quoteStay(
      input({
        currency: 'JPY',
        tax: { ...TAX, included: true },
        fees: [],
        occupancy: { adults: 2, children: 0, rooms: 1 },
        ...overrides,
      }),
    );

  it('charges exactly the nightly price x nights: 38,000 for two nights is 76,000, tax in it', () => {
    const quote = inclusive({
      stay: { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
      nightlyRates: [night('2028-02-28', 38_000), night('2028-02-29', 38_000)],
    });
    expect(quote).toMatchObject({
      currency: 'JPY',
      roomSubtotal: 76_000,
      feeTotal: 0,
      taxableAmount: 76_000,
      taxAmount: 6_909,
      total: 76_000,
      taxIncluded: true,
    });
    expect(quote.lines.at(-1)).toMatchObject({ kind: 'tax', amount: 6_909 });
  });

  it('never drifts by a minor unit, whatever the nights, rooms and rate', () => {
    for (const rate of [1, 999, 33_333, 38_000, 45_455, 123_457]) {
      for (const [checkOut, nights] of [
        ['2028-02-28', 1],
        ['2028-02-29', 2],
        ['2028-03-01', 3],
      ] as const) {
        for (const rooms of [1, 2, 3]) {
          const quote = inclusive({
            stay: { checkIn: d('2028-02-27'), checkOut: d(checkOut) },
            occupancy: { adults: rooms, children: 0, rooms },
            nightlyRates: input().nightlyRates.map((entry) => ({ ...entry, rate })),
          });
          expect(quote.total).toBe(rate * nights * rooms);
          expect(quote.taxAmount).toBe(computeTax(quote.total, included(1_000)));
        }
      }
    }
  });

  it('adds taxable fees as entered and keeps non-taxable fees out of the tax', () => {
    const quote = inclusive({
      stay: { checkIn: d('2028-02-27'), checkOut: d('2028-02-28') },
      nightlyRates: [night('2028-02-27', 12_000)],
      fees: [cleaning, lodgingTax],
      tax: { ...TAX, basisPoints: 2_000, included: true, rounding: 'half_up' },
    });
    // 12,000 + 3,000 cleaning (taxable) + 2 x 200 levy (not taxable).
    expect(quote).toMatchObject({
      roomSubtotal: 12_000,
      feeTotal: 3_400,
      taxableAmount: 15_000,
      taxAmount: 2_500,
      total: 15_400,
    });
  });
});
