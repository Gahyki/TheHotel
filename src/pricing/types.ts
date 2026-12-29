import type { FeeKind, IsoDate, LocalizedText, Occupancy, Stay, Yen } from '../core/types.ts';

/** Tax-exclusive price of one room for one night. */
export interface NightlyRate {
  date: IsoDate;
  rateYen: Yen;
}

export interface FeeRule {
  code: string;
  name: LocalizedText;
  kind: FeeKind;
  /** Per stay, per room-night, or per guest-night depending on kind. Tax-exclusive when taxable. */
  amountYen: Yen;
  /** Taxable fees carry consumption tax; non-taxable ones (e.g. a local lodging tax) do not. */
  taxable: boolean;
}

export interface QuoteInput {
  stay: Stay;
  occupancy: Occupancy;
  /** Exactly one entry per night of the stay. */
  nightlyRates: NightlyRate[];
  fees: FeeRule[];
  /** 1000 = 10% Japan consumption tax. */
  consumptionTaxBasisPoints: number;
}

export type PriceLineKind = 'room_night' | 'fee' | 'consumption_tax';

export interface PriceLine {
  kind: PriceLineKind;
  /** Fee code for fees, 'room' for room nights, 'consumption_tax' for tax. */
  code: string;
  /** The fee's name (FeeRule.name) on fee lines; null on room nights and tax, which the site labels. */
  name: LocalizedText | null;
  /** The night for room_night lines; null otherwise. */
  date: IsoDate | null;
  quantity: number;
  unitYen: Yen;
  amountYen: Yen;
  taxable: boolean;
}

/** Everything the guest pays, in integer yen. totalYen is tax-inclusive and is the price to display. */
export interface PriceQuote {
  /** Stored as Booking.priceBreakdown; a new shape gets a new version. */
  version: 1;
  currency: 'JPY';
  nights: number;
  rooms: number;
  lines: PriceLine[];
  roomSubtotalYen: Yen;
  feesYen: Yen;
  taxableYen: Yen;
  taxYen: Yen;
  totalYen: Yen;
  taxBasisPoints: number;
  /** Consumption tax is computed once on the taxable subtotal and rounded down to the yen. */
  taxRounding: 'floor';
}

export interface RatePlanQuoteRequest {
  ratePlanId: string;
  stay: Stay;
  occupancy: Occupancy;
}
