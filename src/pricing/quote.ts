import { notImplemented } from '../core/errors.ts';
import type { Yen } from '../core/types.ts';
import type { PriceQuote, QuoteInput } from './types.ts';

/**
 * Pure: base rate x nights x rooms + fees + consumption tax. Fee lines carry the fee's name. Throws
 * RATE_NOT_AVAILABLE when a night has no rate.
 */
export function quoteStay(_input: QuoteInput): PriceQuote {
  return notImplemented('quoteStay');
}

/** floor(taxableYen * basisPoints / 10000), in integers only. */
export function consumptionTax(_taxableYen: Yen, _basisPoints: number): Yen {
  return notImplemented('consumptionTax');
}
