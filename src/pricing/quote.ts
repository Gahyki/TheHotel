import { type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import { isCurrencyCode, isMoney } from '../core/money.ts';
import {
  type FeeKind,
  type IsoDate,
  type LocalizedText,
  type Money,
  type Occupancy,
  TAX_ROUNDINGS,
  type TaxRounding,
  type TaxRule,
} from '../core/types.ts';
import { eachNight, isIsoDate, parseStay } from '../dates/calendar.ts';
import type { FeeRule, PriceLine, PriceQuote, QuoteInput } from './types.ts';

const FEE_KINDS: readonly FeeKind[] = ['per_stay', 'per_night', 'per_guest_night'];

function isCount(value: unknown, min: number): boolean {
  return Number.isSafeInteger(value) && (value as number) >= min;
}

function isBasisPoints(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10_000;
}

/** Rooms and adults at least 1, children at least 0, all integers. Throws OCCUPANCY_INVALID. */
export function assertOccupancy(occupancy: Occupancy): void {
  const issues: FieldIssue[] = [];
  if (!isCount(occupancy.rooms, 1)) issues.push({ path: 'rooms', code: 'OCCUPANCY_INVALID' });
  if (!isCount(occupancy.adults, 1)) issues.push({ path: 'adults', code: 'OCCUPANCY_INVALID' });
  if (!isCount(occupancy.children, 0)) {
    issues.push({ path: 'children', code: 'OCCUPANCY_INVALID' });
  }
  if (issues.length > 0) throw new HotelError('OCCUPANCY_INVALID', 'Invalid occupancy', { issues });
}

function feeQuantity(kind: FeeKind, nights: number, occupancy: Occupancy): number {
  if (kind === 'per_stay') return 1;
  if (kind === 'per_night') return nights * occupancy.rooms;
  return nights * (occupancy.adults + occupancy.children);
}

/** Each rate by date; quoteStay reads only the stay's nights, so other dates are ignored. */
function ratesByDate(input: QuoteInput): Map<IsoDate, Money> {
  const issues: FieldIssue[] = [];
  const seen = new Set<string>();
  const rates = new Map<IsoDate, Money>();
  input.nightlyRates.forEach((night, index) => {
    const path = `nightlyRates.${index}`;
    if (!isIsoDate(night.date)) {
      issues.push({ path: `${path}.date`, code: 'DATE_INVALID' });
    } else if (seen.has(night.date)) {
      issues.push({ path: `${path}.date`, code: 'VALIDATION_FAILED' });
    } else if (!isMoney(night.rate)) {
      issues.push({ path: `${path}.rate`, code: 'VALIDATION_FAILED' });
    } else {
      rates.set(night.date, night.rate);
    }
    seen.add(night.date);
  });
  if (issues.length > 0) throw validationError(issues, 'Invalid nightly rates');
  return rates;
}

function assertFees(fees: readonly FeeRule[]): void {
  const issues: FieldIssue[] = [];
  fees.forEach((fee, index) => {
    if (!FEE_KINDS.includes(fee.kind)) {
      issues.push({ path: `fees.${index}.kind`, code: 'VALIDATION_FAILED' });
    }
    if (!isMoney(fee.amount)) {
      issues.push({ path: `fees.${index}.amount`, code: 'VALIDATION_FAILED' });
    }
  });
  if (issues.length > 0) throw validationError(issues, 'Invalid fees');
}

function isLocalizedText(value: unknown): value is LocalizedText {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0 &&
    Object.values(value).every((text) => typeof text === 'string')
  );
}

function assertTax(tax: TaxRule): void {
  const issues: FieldIssue[] = [];
  if (!isBasisPoints(tax?.basisPoints)) {
    issues.push({ path: 'tax.basisPoints', code: 'VALIDATION_FAILED' });
  }
  if (typeof tax?.included !== 'boolean') {
    issues.push({ path: 'tax.included', code: 'VALIDATION_FAILED' });
  }
  if (!TAX_ROUNDINGS.includes(tax?.rounding)) {
    issues.push({ path: 'tax.rounding', code: 'VALIDATION_FAILED' });
  }
  if (!isLocalizedText(tax?.name)) issues.push({ path: 'tax.name', code: 'VALIDATION_FAILED' });
  if (issues.length > 0) throw validationError(issues, 'Invalid tax');
}

/** A total past Number.MAX_SAFE_INTEGER minor units cannot be stored or charged. */
function safe(amount: number, path: string): Money {
  if (!Number.isSafeInteger(amount)) throw validationError([{ path, code: 'VALIDATION_FAILED' }]);
  return amount;
}

/**
 * Pure: nightly rate x nights x rooms + fees, with the property's tax (see PriceQuote). Fee lines
 * carry the fee's name, the tax line the tax's. Throws DATE_INVALID or
 * STAY_CHECKOUT_NOT_AFTER_CHECKIN for the stay, OCCUPANCY_INVALID, VALIDATION_FAILED for a
 * malformed currency, rate, fee or tax (or a total past the safe-integer range), and
 * RATE_NOT_AVAILABLE (details.dates) when a night has no rate.
 */
export function quoteStay(input: QuoteInput): PriceQuote {
  const stay = parseStay(input.stay);
  const { occupancy, tax } = input;
  assertOccupancy(occupancy);
  if (!isCurrencyCode(input.currency)) {
    throw validationError([{ path: 'currency', code: 'VALIDATION_FAILED' }]);
  }
  assertFees(input.fees);
  assertTax(tax);
  const rates = ratesByDate(input);
  const nights = eachNight(stay);
  const missing = nights.filter((date) => !rates.has(date));
  if (missing.length > 0) {
    throw new HotelError('RATE_NOT_AVAILABLE', 'No rate for some nights of the stay', {
      dates: missing,
    });
  }

  const { rooms } = occupancy;
  const lines: PriceLine[] = nights.map((date) => {
    const unitAmount = rates.get(date) ?? 0;
    return {
      kind: 'room_night',
      code: 'room',
      name: null,
      date,
      quantity: rooms,
      unitAmount,
      amount: safe(unitAmount * rooms, 'nightlyRates'),
      taxable: true,
    };
  });
  const roomSubtotal = safe(
    lines.reduce((sum, line) => sum + line.amount, 0),
    'nightlyRates',
  );
  let feeTotal = 0;
  let taxableAmount = roomSubtotal;
  for (const fee of input.fees) {
    const quantity = feeQuantity(fee.kind, nights.length, occupancy);
    const amount = safe(fee.amount * quantity, 'fees');
    feeTotal = safe(feeTotal + amount, 'fees');
    if (fee.taxable) taxableAmount = safe(taxableAmount + amount, 'fees');
    lines.push({
      kind: 'fee',
      code: fee.code,
      name: fee.name,
      date: null,
      quantity,
      unitAmount: fee.amount,
      amount,
      taxable: fee.taxable,
    });
  }
  const taxAmount = computeTax(taxableAmount, tax);
  lines.push({
    kind: 'tax',
    code: 'tax',
    name: tax.name,
    date: null,
    quantity: 1,
    unitAmount: taxAmount,
    amount: taxAmount,
    taxable: false,
  });
  return {
    version: 2,
    currency: input.currency,
    nights: nights.length,
    rooms,
    lines,
    roomSubtotal,
    feeTotal,
    taxableAmount,
    taxAmount,
    total: safe(roomSubtotal + feeTotal + (tax.included ? 0 : taxAmount), 'total'),
    taxName: tax.name,
    taxBasisPoints: tax.basisPoints,
    taxIncluded: tax.included,
    taxRounding: tax.rounding,
  };
}

function divide(numerator: bigint, denominator: bigint, rounding: TaxRounding): bigint {
  if (rounding === 'ceil') return (numerator + denominator - 1n) / denominator;
  if (rounding === 'half_up') return (2n * numerator + denominator) / (2n * denominator);
  return numerator / denominator;
}

/**
 * The tax on an amount in minor units, in integers only. Tax added on top (included false):
 * amount x bp / 10000. Tax included in the amount: the part of it that is tax,
 * amount x bp / (10000 + bp), so amount - tax is the net. Rounded once by `rounding`: floor (down),
 * half_up (a half rounds up) or ceil (up).
 */
export function computeTax(
  amount: Money,
  tax: Pick<TaxRule, 'basisPoints' | 'included' | 'rounding'>,
): Money {
  if (!isMoney(amount)) throw new RangeError(`not an amount in minor units: ${amount}`);
  if (!isBasisPoints(tax.basisPoints)) {
    throw new RangeError(`basis points must be an integer in 0..10000: ${tax.basisPoints}`);
  }
  if (!TAX_ROUNDINGS.includes(tax.rounding)) throw new RangeError(`bad rounding: ${tax.rounding}`);
  const basisPoints = BigInt(tax.basisPoints);
  const denominator = tax.included ? 10_000n + basisPoints : 10_000n;
  return Number(divide(BigInt(amount) * basisPoints, denominator, tax.rounding));
}
