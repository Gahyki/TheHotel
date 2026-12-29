import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, LocalizedText } from '../core/types.ts';
import { consumptionTax, quoteStay } from './quote.ts';
import type { FeeRule, QuoteInput } from './types.ts';

const d = (value: string) => value as IsoDate;

function text(en: string): LocalizedText {
  return { en, ja: `${en} (ja)`, zhCN: `${en} (zh-CN)`, zhTW: `${en} (zh-TW)`, ko: `${en} (ko)` };
}

const cleaning: FeeRule = {
  code: 'cleaning',
  name: text('Cleaning fee'),
  kind: 'per_stay',
  amountYen: 3_000,
  taxable: true,
};
const service: FeeRule = {
  code: 'service',
  name: text('Service fee'),
  kind: 'per_night',
  amountYen: 500,
  taxable: true,
};
const lodgingTax: FeeRule = {
  code: 'lodging_tax',
  name: text('Accommodation tax'),
  kind: 'per_guest_night',
  amountYen: 200,
  taxable: false,
};

function input(overrides: Partial<QuoteInput> = {}): QuoteInput {
  return {
    stay: { checkIn: d('2028-02-27'), checkOut: d('2028-03-01') },
    occupancy: { adults: 2, children: 1, rooms: 2 },
    nightlyRates: [
      { date: d('2028-02-27'), rateYen: 20_000 },
      { date: d('2028-02-28'), rateYen: 20_000 },
      { date: d('2028-02-29'), rateYen: 25_000 },
    ],
    fees: [cleaning, service, lodgingTax],
    consumptionTaxBasisPoints: 1_000,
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

describe('consumptionTax', () => {
  it('rounds down to the yen', () => {
    expect(consumptionTax(1_999, 1_000)).toBe(199);
    expect(consumptionTax(9, 1_000)).toBe(0);
    expect(consumptionTax(10, 1_000)).toBe(1);
    expect(consumptionTax(12_345, 1_000)).toBe(1_234);
    expect(consumptionTax(12_345, 800)).toBe(987);
    expect(consumptionTax(12_345, 0)).toBe(0);
    expect(consumptionTax(12_345, 10_000)).toBe(12_345);
  });

  it('stays exact on amounts where floating point would not', () => {
    expect(consumptionTax(Number.MAX_SAFE_INTEGER, 10_000)).toBe(Number.MAX_SAFE_INTEGER);
    expect(consumptionTax(Number.MAX_SAFE_INTEGER, 1_000)).toBe(900_719_925_474_099);
  });

  it('refuses fractional, negative or out-of-range input', () => {
    expect(() => consumptionTax(100.5, 1_000)).toThrow(RangeError);
    expect(() => consumptionTax(-1, 1_000)).toThrow(RangeError);
    expect(() => consumptionTax(100, 10_001)).toThrow(RangeError);
    expect(() => consumptionTax(100, 99.5)).toThrow(RangeError);
  });
});

describe('quoteStay', () => {
  it('prices rate x nights x rooms, each fee kind and tax on the taxable subtotal', () => {
    const quote = quoteStay(input());
    expect(quote).toEqual({
      version: 1,
      currency: 'JPY',
      nights: 3,
      rooms: 2,
      lines: [
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-27',
          quantity: 2,
          unitYen: 20_000,
          amountYen: 40_000,
          taxable: true,
        },
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-28',
          quantity: 2,
          unitYen: 20_000,
          amountYen: 40_000,
          taxable: true,
        },
        {
          kind: 'room_night',
          code: 'room',
          name: null,
          date: '2028-02-29',
          quantity: 2,
          unitYen: 25_000,
          amountYen: 50_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'cleaning',
          name: cleaning.name,
          date: null,
          quantity: 1,
          unitYen: 3_000,
          amountYen: 3_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'service',
          name: service.name,
          date: null,
          quantity: 6,
          unitYen: 500,
          amountYen: 3_000,
          taxable: true,
        },
        {
          kind: 'fee',
          code: 'lodging_tax',
          name: lodgingTax.name,
          date: null,
          quantity: 9,
          unitYen: 200,
          amountYen: 1_800,
          taxable: false,
        },
        {
          kind: 'consumption_tax',
          code: 'consumption_tax',
          name: null,
          date: null,
          quantity: 1,
          unitYen: 13_600,
          amountYen: 13_600,
          taxable: false,
        },
      ],
      roomSubtotalYen: 130_000,
      feesYen: 7_800,
      taxableYen: 136_000,
      taxYen: 13_600,
      totalYen: 151_400,
      taxBasisPoints: 1_000,
      taxRounding: 'floor',
    });
    const lineSum = quote.lines.reduce((sum, line) => sum + line.amountYen, 0);
    expect(lineSum).toBe(quote.totalYen);
  });

  it('names fee lines with the fee name and leaves room nights and tax unnamed', () => {
    const quote = quoteStay(input());
    for (const line of quote.lines) {
      if (line.kind === 'fee') expect(line.name?.en).toMatch(/fee|tax/);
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
        nightlyRates: [{ date: d('2028-02-27'), rateYen: 1_005 }],
        fees: [{ ...cleaning, amountYen: 1_005 }],
      }),
    );
    // Per line it would be 100 + 100; once on 2,010 it is 201.
    expect(quote.taxableYen).toBe(2_010);
    expect(quote.taxYen).toBe(201);
    expect(quote.totalYen).toBe(2_211);
  });

  it('keeps a non-taxable fee out of the taxable subtotal', () => {
    const quote = quoteStay(input({ fees: [lodgingTax] }));
    expect(quote.feesYen).toBe(1_800);
    expect(quote.taxableYen).toBe(130_000);
    expect(quote.taxYen).toBe(13_000);
    expect(quote.totalYen).toBe(130_000 + 1_800 + 13_000);
  });

  it('charges a per-stay fee once whatever the rooms, and per-night fees per room-night', () => {
    const oneRoom = quoteStay(input({ occupancy: { adults: 2, children: 1, rooms: 1 } }));
    const fee = (code: string) => oneRoom.lines.find((line) => line.code === code);
    expect(fee('cleaning')?.quantity).toBe(1);
    expect(fee('service')?.quantity).toBe(3);
    expect(fee('lodging_tax')?.quantity).toBe(9);
    expect(oneRoom.roomSubtotalYen).toBe(65_000);
    expect(oneRoom.rooms).toBe(1);
  });

  it('uses the tax rate it is given', () => {
    const quote = quoteStay(input({ fees: [], consumptionTaxBasisPoints: 800 }));
    expect(quote.taxBasisPoints).toBe(800);
    expect(quote.taxYen).toBe(10_400);
    const free = quoteStay(input({ fees: [], consumptionTaxBasisPoints: 0 }));
    expect(free.taxYen).toBe(0);
    expect(free.lines.at(-1)).toMatchObject({ kind: 'consumption_tax', amountYen: 0 });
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
    expect(leap.roomSubtotalYen).toBe(45_000);

    const common = quoteStay(
      input({
        stay: { checkIn: d('2027-02-28'), checkOut: d('2027-03-01') },
        nightlyRates: [{ date: d('2027-02-28'), rateYen: 20_000 }],
        fees: [],
        occupancy: { adults: 1, children: 0, rooms: 1 },
      }),
    );
    expect(common.nights).toBe(1);
    expect(common.totalYen).toBe(22_000);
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
            { date: d('2027-02-28'), rateYen: 20_000 },
            { date: d('2027-02-29'), rateYen: 20_000 },
          ],
        }),
      ),
    );
    expect(rates.code).toBe('VALIDATION_FAILED');
    expect(rates.details.issues).toEqual([{ path: 'nightlyRates.1.date', code: 'DATE_INVALID' }]);
  });

  it('throws RATE_NOT_AVAILABLE naming every night without a rate', () => {
    const error = thrown(() =>
      quoteStay(input({ nightlyRates: [{ date: d('2028-02-28'), rateYen: 20_000 }] })),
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
          { date: d('2028-02-26'), rateYen: 1 },
          { date: d('2028-03-01'), rateYen: 1 },
        ],
      }),
    );
    expect(quote.roomSubtotalYen).toBe(130_000);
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
    expect(issues({ nightlyRates: [...nights, { date: d('2028-02-28'), rateYen: 1 }] })).toEqual([
      { path: 'nightlyRates.3.date', code: 'VALIDATION_FAILED' },
    ]);
    expect(
      issues({ nightlyRates: [{ date: d('2028-02-27'), rateYen: -1 }, ...nights.slice(1)] }),
    ).toEqual([{ path: 'nightlyRates.0.rateYen', code: 'VALIDATION_FAILED' }]);
    expect(
      issues({ nightlyRates: [{ date: d('2028-02-27'), rateYen: 1.5 }, ...nights.slice(1)] }),
    ).toEqual([{ path: 'nightlyRates.0.rateYen', code: 'VALIDATION_FAILED' }]);
    expect(
      issues({ fees: [{ ...cleaning, kind: 'per_room' as FeeRule['kind'], amountYen: -5 }] }),
    ).toEqual([
      { path: 'fees.0.kind', code: 'VALIDATION_FAILED' },
      { path: 'fees.0.amountYen', code: 'VALIDATION_FAILED' },
    ]);
    for (const consumptionTaxBasisPoints of [-1, 10_001, 1_000.5]) {
      expect(issues({ consumptionTaxBasisPoints })).toEqual([
        { path: 'consumptionTaxBasisPoints', code: 'VALIDATION_FAILED' },
      ]);
    }
  });
});
