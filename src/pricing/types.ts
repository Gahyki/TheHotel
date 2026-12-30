import type {
  CurrencyCode,
  FeeKind,
  IsoDate,
  LocalizedText,
  Money,
  Occupancy,
  Stay,
  TaxRounding,
  TaxRule,
} from '../core/types.ts';

/** The price of one room for one night, as entered: with the tax included when the tax says so. */
export interface NightlyRate {
  date: IsoDate;
  rate: Money;
}

export interface FeeRule {
  code: string;
  name: LocalizedText;
  kind: FeeKind;
  /** Per stay, per room-night, or per guest-night depending on kind; as entered, like rates. */
  amount: Money;
  /** Taxable fees carry the property's tax; others (e.g. a local lodging tax) do not. */
  taxable: boolean;
}

export interface QuoteInput {
  stay: Stay;
  occupancy: Occupancy;
  /** ISO 4217: every amount of the input and the quote is in its minor unit. */
  currency: CurrencyCode;
  /** Exactly one entry per night of the stay. */
  nightlyRates: NightlyRate[];
  fees: FeeRule[];
  tax: TaxRule;
}

export type PriceLineKind = 'room_night' | 'fee' | 'tax';

export interface PriceLine {
  kind: PriceLineKind;
  /** Fee code for fees, 'room' for room nights, 'tax' for the tax. */
  code: string;
  /**
   * The fee's name on fee lines and the tax's name on the tax line; null on room nights (which the
   * site labels) and on tax lines of quotes made before tax names were stored.
   */
  name: LocalizedText | null;
  /** The night for room_night lines; null otherwise. */
  date: IsoDate | null;
  quantity: number;
  unitAmount: Money;
  amount: Money;
  taxable: boolean;
}

/**
 * Everything the guest pays, in minor units of `currency`. total is the price to display. With
 * taxIncluded, the room and fee lines are the entered prices with the tax in them, total is exactly
 * their sum, and taxAmount (the tax line) is the part of total that is tax. Without it, taxAmount is
 * added on top: total = roomSubtotal + feeTotal + taxAmount.
 */
export interface PriceQuote {
  /** Stored as Booking.priceBreakdown; a new shape gets a new version. */
  version: 2;
  currency: CurrencyCode;
  nights: number;
  rooms: number;
  lines: PriceLine[];
  roomSubtotal: Money;
  feeTotal: Money;
  /** The room nights and taxable fees the tax is worked out on (tax-inclusive when taxIncluded). */
  taxableAmount: Money;
  taxAmount: Money;
  total: Money;
  taxName: LocalizedText;
  taxBasisPoints: number;
  taxIncluded: boolean;
  /** Tax is worked out once on taxableAmount and rounded to the minor unit by this rule. */
  taxRounding: TaxRounding;
}

export interface RatePlanQuoteRequest {
  ratePlanId: string;
  stay: Stay;
  occupancy: Occupancy;
}
