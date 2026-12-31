import { minorUnitDigits, toDecimalString } from '../core/money.ts';
import type {
  CurrencyCode,
  IsoDate,
  Locale,
  LocalTime,
  Money,
  PostalAddress,
  TimeZone,
} from '../core/types.ts';
import { parseIsoDate, parseLocalTime } from '../dates/calendar.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.
// Intl does the wording, so any BCP 47 locale works; the server and an old browser may differ in
// small ways (spaces, abbreviations).

const DATE: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
};
const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

/**
 * How dates and times are written: Intl options over the defaults, `date` over { weekday: 'short',
 * year: 'numeric', month: 'short', day: 'numeric' } and `time` over { hour: 'numeric', minute:
 * '2-digit' }. E.g. { time: { hour: '2-digit', hourCycle: 'h23' } } for "00:00" and "15:00" in
 * every locale. A `timeZone` in them is ignored: a date or a wall time has none, and
 * formatDateTime takes the zone it is given.
 */
export interface DateTimeOptions {
  date?: Intl.DateTimeFormatOptions;
  time?: Intl.DateTimeFormatOptions;
}

/**
 * An amount in minor units, in its currency, for the locale: 12345 JPY "¥12,345" (en), 1999 USD
 * "$19.99" (en-US), 1234567 KWD "KWD 1,234.567". Always the currency's own ISO digits, no
 * conversion. `currencyDisplay` as for Intl.NumberFormat ("name" gives "19.99 US dollars").
 */
export function formatMoney(
  amount: Money,
  currency: CurrencyCode,
  locale: Locale,
  options: { currencyDisplay?: 'symbol' | 'narrowSymbol' | 'code' | 'name' } = {},
): string {
  const digits = minorUnitDigits(currency);
  const format = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    currencyDisplay: options.currencyDisplay ?? 'symbol',
  });
  // A decimal string keeps every digit exact, whatever the amount.
  return format.format(toDecimalString(amount, currency) as `${number}`);
}

function calendarDay(date: IsoDate): number {
  const [year, month, day] = parseIsoDate(date).split('-').map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day);
}

function dateFormat(locale: Locale, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale, { ...DATE, ...options, timeZone: 'UTC' });
}

/**
 * A calendar date, no zone involved: "Tue, Feb 29, 2028" (en), "2028年2月29日(火)" (ja); `options`
 * over the defaults. Throws DATE_INVALID.
 */
export function formatDate(
  date: IsoDate,
  locale: Locale,
  options?: Intl.DateTimeFormatOptions,
): string {
  return dateFormat(locale, options).format(calendarDay(date));
}

/** formatDate's text in Intl parts (weekday, day, literal, ...), e.g. to keep a weekday whole. */
export function formatDateParts(
  date: IsoDate,
  locale: Locale,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatPart[] {
  return dateFormat(locale, options).formatToParts(calendarDay(date));
}

/**
 * A wall time as the locale writes it: "3:00 PM" (en), "15:00" (ja); `options` over the defaults.
 * Throws TIME_INVALID.
 */
export function formatTime(
  time: LocalTime,
  locale: Locale,
  options?: Intl.DateTimeFormatOptions,
): string {
  const [hour, minute] = parseLocalTime(time).split(':').map(Number) as [number, number];
  return new Intl.DateTimeFormat(locale, { ...TIME, ...options, timeZone: 'UTC' }).format(
    Date.UTC(2000, 0, 1, hour, minute),
  );
}

/** An instant as the local date and time in a zone, e.g. "Tue, Feb 29, 2028, 3:00 PM". */
export function formatDateTime(
  instant: Date,
  timeZone: TimeZone,
  locale: Locale,
  options: DateTimeOptions = {},
): string {
  if (Number.isNaN(instant.getTime())) throw new RangeError('not a valid instant');
  return new Intl.DateTimeFormat(locale, {
    ...DATE,
    ...options.date,
    ...TIME,
    ...options.time,
    timeZone,
  }).format(instant);
}

export type AddressPart = Exclude<keyof PostalAddress, 'countryCode'> | 'country';

/** Lines first, then the town, the area and the postal code: a neutral order, not any country's. */
export const DEFAULT_ADDRESS_ORDER: readonly AddressPart[] = [
  'addressLine1',
  'addressLine2',
  'locality',
  'administrativeArea',
  'postalCode',
];

/**
 * The address on one line, its parts in `order` (the site passes each country's own) joined by
 * `separator`; empty parts are left out. 'country' is the country's name in `locale` (Intl).
 */
export function formatAddress(
  address: PostalAddress,
  options: { order?: readonly AddressPart[]; separator?: string; locale?: Locale } = {},
): string {
  const country = () => {
    try {
      const names = new Intl.DisplayNames(options.locale ?? 'en', { type: 'region' });
      return names.of(address.countryCode) ?? address.countryCode;
    } catch {
      return address.countryCode;
    }
  };
  return (options.order ?? DEFAULT_ADDRESS_ORDER)
    .map((part) => (part === 'country' ? country() : address[part]))
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join(options.separator ?? ', ');
}
