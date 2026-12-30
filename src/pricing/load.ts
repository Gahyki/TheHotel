import { HotelError } from '../core/errors.ts';
import type { Occupancy, Stay } from '../core/types.ts';
import { eachNight, parseStay } from '../dates/calendar.ts';
import type { HotelQueryable } from '../db/client.ts';
import { assertOccupancy, quoteStay } from './quote.ts';
import type { FeeRule, PriceQuote, QuoteInput, RatePlanQuoteRequest } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads the plan's nightly rate, date overrides, the property's fees (by code) and tax rate in one
 * statement. Prices any existing plan, active or not: callers that sell check `active`. Throws
 * RATE_PLAN_NOT_FOUND, and the stay and occupancy errors of quoteStay before any query.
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
    .select('nightlyRateYen')
    .include('rateDays', (days) =>
      days
        .where((day) => day.date.gte(stay.checkIn))
        .where((day) => day.date.lt(stay.checkOut))
        .select('date', 'nightlyRateYen'),
    )
    .include('roomType', (roomType) =>
      roomType
        .select('id')
        .include('property', (property) =>
          property
            .select('consumptionTaxBasisPoints')
            .include('fees', (fees) =>
              fees
                .select('code', 'name', 'kind', 'amountYen', 'taxable')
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
 * stay's are read) and the property's fees and tax rate.
 */
export function quoteInputFrom(
  request: { stay: Stay; occupancy: Occupancy },
  plan: {
    nightlyRateYen: number;
    rateDays: ReadonlyArray<{ date: string; nightlyRateYen: number }>;
  },
  property: { consumptionTaxBasisPoints: number; fees: readonly FeeRule[] },
): QuoteInput {
  const overrides = new Map<string, number>(
    plan.rateDays.map((day) => [day.date, day.nightlyRateYen]),
  );
  return {
    stay: request.stay,
    occupancy: request.occupancy,
    nightlyRates: eachNight(request.stay).map((date) => ({
      date,
      rateYen: overrides.get(date) ?? plan.nightlyRateYen,
    })),
    fees: property.fees.map((fee) => ({
      code: fee.code,
      name: fee.name,
      kind: fee.kind,
      amountYen: fee.amountYen,
      taxable: fee.taxable,
    })),
    consumptionTaxBasisPoints: property.consumptionTaxBasisPoints,
  };
}

/** quoteStay on loadQuoteInput. */
export async function quoteRatePlan(
  db: HotelQueryable,
  request: RatePlanQuoteRequest,
): Promise<PriceQuote> {
  return quoteStay(await loadQuoteInput(db, request));
}
