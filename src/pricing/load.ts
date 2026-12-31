import { HotelError } from '../core/errors.ts';
import type { LocalizedText, Occupancy, Stay, TaxRounding } from '../core/types.ts';
import { eachNight, parseStay } from '../dates/calendar.ts';
import type { HotelQueryable } from '../db/client.ts';
import { assertOccupancy, quoteStay } from './quote.ts';
import type { FeeRule, PriceQuote, QuoteInput, RatePlanQuoteRequest } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Property columns a quote needs besides its fees. */
export const PRICING_FIELDS = [
  'currency',
  'taxName',
  'taxBasisPoints',
  'pricesIncludeTax',
  'taxRounding',
] as const;

/** A property as quotes read it: currency, tax and fees (fee names and taxName as stored). */
export interface PricedProperty {
  currency: string;
  taxName: unknown;
  taxBasisPoints: number;
  pricesIncludeTax: boolean;
  taxRounding: TaxRounding;
  fees: ReadonlyArray<Omit<FeeRule, 'name'> & { name: unknown }>;
}

/**
 * Reads the plan's nightly rate, date overrides, the property's currency, tax and fees (by code)
 * in one statement. Prices any existing plan, active or not: callers that sell check `active`.
 * Throws RATE_PLAN_NOT_FOUND, and the stay and occupancy errors of quoteStay before any query.
 */
export async function loadQuoteInput(
  db: HotelQueryable,
  request: RatePlanQuoteRequest,
): Promise<QuoteInput> {
  const stay = parseStay(request.stay);
  assertOccupancy(request.occupancy);
  const notFound = () =>
    new HotelError('RATE_PLAN_NOT_FOUND', 'Rate plan not found', {
      ratePlanId: request.ratePlanId,
    });
  if (typeof request.ratePlanId !== 'string' || !UUID.test(request.ratePlanId)) throw notFound();
  const plan = await db.orm.public.RatePlan.where({ id: request.ratePlanId })
    .select('nightlyRate')
    .include('rateDays', (days) =>
      days
        .where((day) => day.date.gte(stay.checkIn))
        .where((day) => day.date.lt(stay.checkOut))
        .select('date', 'nightlyRate'),
    )
    .include('roomType', (roomType) =>
      roomType
        .select('id')
        .include('property', (property) =>
          property
            .select(...PRICING_FIELDS)
            .include('fees', (fees) =>
              fees
                .select('code', 'name', 'kind', 'amount', 'taxable')
                .orderBy((fee) => fee.code.asc()),
            ),
        ),
    )
    .first();
  const property = plan?.roomType?.property;
  if (!plan || !property) throw notFound();
  return quoteInputFrom({ stay, occupancy: request.occupancy }, plan, property);
}

/**
 * A QuoteInput from loaded rows: the plan's nightly rate with its rate days (any dates; only the
 * stay's are read) and the property's currency, tax and fees.
 */
export function quoteInputFrom(
  request: { stay: Stay; occupancy: Occupancy },
  plan: {
    nightlyRate: number;
    rateDays: ReadonlyArray<{ date: string; nightlyRate: number }>;
  },
  property: PricedProperty,
): QuoteInput {
  const overrides = new Map<string, number>(
    plan.rateDays.map((day) => [day.date, day.nightlyRate]),
  );
  return {
    stay: request.stay,
    occupancy: request.occupancy,
    currency: property.currency,
    nightlyRates: eachNight(request.stay).map((date) => ({
      date,
      rate: overrides.get(date) ?? plan.nightlyRate,
    })),
    fees: property.fees.map((fee) => ({
      code: fee.code,
      name: fee.name as LocalizedText,
      kind: fee.kind,
      amount: fee.amount,
      taxable: fee.taxable,
    })),
    tax: {
      name: property.taxName as LocalizedText,
      basisPoints: property.taxBasisPoints,
      included: property.pricesIncludeTax,
      rounding: property.taxRounding,
    },
  };
}

/** quoteStay on loadQuoteInput. */
export async function quoteRatePlan(
  db: HotelQueryable,
  request: RatePlanQuoteRequest,
): Promise<PriceQuote> {
  return quoteStay(await loadQuoteInput(db, request));
}
