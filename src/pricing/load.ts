import { notImplemented } from '../core/errors.ts';
import type { HotelQueryable } from '../db/client.ts';
import type { PriceQuote, QuoteInput, RatePlanQuoteRequest } from './types.ts';

/** Reads the plan's nightly rate, date overrides, the property's fees and tax rate. Throws RATE_PLAN_NOT_FOUND. */
export async function loadQuoteInput(
  _db: HotelQueryable,
  _request: RatePlanQuoteRequest,
): Promise<QuoteInput> {
  return notImplemented('loadQuoteInput');
}

export async function quoteRatePlan(
  _db: HotelQueryable,
  _request: RatePlanQuoteRequest,
): Promise<PriceQuote> {
  return notImplemented('quoteRatePlan');
}
