import { notImplemented } from '../core/errors.ts';
import type { IsoDate, Locale, LocalTime, TierKind, Yen } from '../core/types.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

/** Tax-inclusive yen as shown to guests, e.g. "¥12,345" (no other currency, no decimals). */
export function formatYen(_amountYen: Yen, _locale: Locale): string {
  return notImplemented('formatYen');
}

/** A hotel-local date, e.g. "2028年2月29日(火)" in ja. */
export function formatHotelDate(_date: IsoDate, _locale: Locale): string {
  return notImplemented('formatHotelDate');
}

/** An instant shown in Asia/Tokyo with a JST marker. */
export function formatHotelDateTime(_instant: Date, _locale: Locale): string {
  return notImplemented('formatHotelDateTime');
}

/** "15:00 JST" style. */
export function formatHotelTime(_time: LocalTime, _locale: Locale): string {
  return notImplemented('formatHotelTime');
}

/** The fixed label of a tier class (all five kinds); "Double King" for the top tier. */
export function tierKindLabel(_kind: TierKind, _locale: Locale): string {
  return notImplemented('tierKindLabel');
}
