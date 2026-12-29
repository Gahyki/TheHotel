import { type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import type { FeeKind, IsoDate, Occupancy, Stay, Yen } from '../core/types.ts';
import { eachNight, isIsoDate, parseStay } from '../dates/calendar.ts';
import type { FeeRule, PriceLine, PriceQuote, QuoteInput } from './types.ts';

const FEE_KINDS: readonly FeeKind[] = ['per_stay', 'per_night', 'per_guest_night'];

function isYen(value: unknown): value is Yen {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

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

/** The rate of each night inside the stay; entries for other dates are ignored. */
function ratesInStay(input: QuoteInput, stay: Stay): Map<IsoDate, Yen> {
  const issues: FieldIssue[] = [];
  const seen = new Set<string>();
  const rates = new Map<IsoDate, Yen>();
  input.nightlyRates.forEach((night, index) => {
    const path = `nightlyRates.${index}`;
    if (!isIsoDate(night.date)) {
      issues.push({ path: `${path}.date`, code: 'DATE_INVALID' });
    } else if (seen.has(night.date)) {
      issues.push({ path: `${path}.date`, code: 'VALIDATION_FAILED' });
    } else if (!isYen(night.rateYen)) {
      issues.push({ path: `${path}.rateYen`, code: 'VALIDATION_FAILED' });
    } else if (night.date >= stay.checkIn && night.date < stay.checkOut) {
      rates.set(night.date, night.rateYen);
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
    if (!isYen(fee.amountYen)) {
      issues.push({ path: `fees.${index}.amountYen`, code: 'VALIDATION_FAILED' });
    }
  });
  if (issues.length > 0) throw validationError(issues, 'Invalid fees');
}

/**
 * Pure: base rate x nights x rooms + fees + consumption tax. Fee lines carry the fee's name. Throws
 * DATE_INVALID or STAY_CHECKOUT_NOT_AFTER_CHECKIN for the stay, OCCUPANCY_INVALID, VALIDATION_FAILED
 * for a malformed rate, fee or tax rate, and RATE_NOT_AVAILABLE (details.dates) when a night has no rate.
 */
export function quoteStay(input: QuoteInput): PriceQuote {
  const stay = parseStay(input.stay);
  const { occupancy } = input;
  assertOccupancy(occupancy);
  assertFees(input.fees);
  const taxBasisPoints = input.consumptionTaxBasisPoints;
  if (!isBasisPoints(taxBasisPoints)) {
    throw validationError([{ path: 'consumptionTaxBasisPoints', code: 'VALIDATION_FAILED' }]);
  }
  const rates = ratesInStay(input, stay);
  const nights = eachNight(stay);
  const missing = nights.filter((date) => !rates.has(date));
  if (missing.length > 0) {
    throw new HotelError('RATE_NOT_AVAILABLE', 'No rate for some nights of the stay', {
      dates: missing,
    });
  }

  const { rooms } = occupancy;
  const lines: PriceLine[] = nights.map((date) => {
    const unitYen = rates.get(date) ?? 0;
    return {
      kind: 'room_night',
      code: 'room',
      name: null,
      date,
      quantity: rooms,
      unitYen,
      amountYen: unitYen * rooms,
      taxable: true,
    };
  });
  const roomSubtotalYen = lines.reduce((sum, line) => sum + line.amountYen, 0);
  let feesYen = 0;
  let taxableYen = roomSubtotalYen;
  for (const fee of input.fees) {
    const quantity = feeQuantity(fee.kind, nights.length, occupancy);
    const amountYen = fee.amountYen * quantity;
    feesYen += amountYen;
    if (fee.taxable) taxableYen += amountYen;
    lines.push({
      kind: 'fee',
      code: fee.code,
      name: fee.name,
      date: null,
      quantity,
      unitYen: fee.amountYen,
      amountYen,
      taxable: fee.taxable,
    });
  }
  const taxYen = consumptionTax(taxableYen, taxBasisPoints);
  lines.push({
    kind: 'consumption_tax',
    code: 'consumption_tax',
    name: null,
    date: null,
    quantity: 1,
    unitYen: taxYen,
    amountYen: taxYen,
    taxable: false,
  });
  return {
    version: 1,
    currency: 'JPY',
    nights: nights.length,
    rooms,
    lines,
    roomSubtotalYen,
    feesYen,
    taxableYen,
    taxYen,
    totalYen: roomSubtotalYen + feesYen + taxYen,
    taxBasisPoints,
    taxRounding: 'floor',
  };
}

/** floor(taxableYen * basisPoints / 10000), in integers only. */
export function consumptionTax(taxableYen: Yen, basisPoints: number): Yen {
  if (!isYen(taxableYen)) throw new RangeError(`taxable amount must be integer yen: ${taxableYen}`);
  if (!isBasisPoints(basisPoints)) {
    throw new RangeError(`basis points must be an integer in 0..10000: ${basisPoints}`);
  }
  return Number((BigInt(taxableYen) * BigInt(basisPoints)) / 10_000n);
}
