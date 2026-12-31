import type { CurrencyCode, Money } from './types.ts';

// Browser-safe (exported by /client): no database code, no node: modules.

// ISO 4217 minor units that are not 2 (the List One table), for the codes Intl knows (it leaves out
// funds codes such as CLF). ICU's own digits differ for some currencies (IQD, IDR, HUF...), so
// amounts follow ISO, not Intl.
const MINOR_UNITS: Readonly<Record<string, number>> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};
// Units of account, not money a guest pays.
const NOT_MONEY = new Set(['XDR', 'XSU']);

let known: ReadonlySet<string> | null = null;

/** An ISO 4217 code Intl knows, written in upper case: "JPY", "USD", "KWD". */
export function isCurrencyCode(value: unknown): value is CurrencyCode {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) return false;
  known ??= new Set(Intl.supportedValuesOf('currency').filter((code) => !NOT_MONEY.has(code)));
  return known.has(value);
}

/** Digits of the currency's minor unit (ISO 4217): JPY 0, USD 2, KWD 3. RangeError if unknown. */
export function minorUnitDigits(currency: CurrencyCode): number {
  if (!isCurrencyCode(currency)) throw new RangeError(`not an ISO 4217 currency: ${currency}`);
  return MINOR_UNITS[currency] ?? 2;
}

/** A safe integer, never negative: an amount in minor units. */
export function isMoney(value: unknown): value is Money {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** 12345 USD -> "123.45", 12345 JPY -> "12345", -5 KWD -> "-0.005": exact, for a provider. */
export function toDecimalString(amount: Money, currency: CurrencyCode): string {
  if (!Number.isSafeInteger(amount)) throw new RangeError(`not an integer amount: ${amount}`);
  const digits = minorUnitDigits(currency);
  const sign = amount < 0 ? '-' : '';
  const units = String(Math.abs(amount)).padStart(digits + 1, '0');
  if (digits === 0) return `${sign}${units}`;
  return `${sign}${units.slice(0, -digits)}.${units.slice(-digits)}`;
}
