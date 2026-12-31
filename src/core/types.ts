/**
 * A BCP 47 language tag the site offers ("ja", "en-GB", "zh-Hant-TW"), in canonical form. The site
 * chooses its locales (settings.i18n); nothing in the library assumes one exists.
 */
export type Locale = string;

/**
 * Text by BCP 47 locale, at least one entry: `{ en: 'Sea view', ja: 'オーシャンビュー' }`. Read it
 * with the site's I18n (`localize`), which follows its fallback chain.
 */
export type LocalizedText = Readonly<Record<Locale, string>>;

/** A calendar date in a property's own time zone, `YYYY-MM-DD`. Build one with `parseIsoDate`. */
export type IsoDate = string & { readonly __isoDate: true };

/** A wall-clock time in a property's own time zone, `HH:MM` (24-hour). */
export type LocalTime = string;

/** An IANA time zone name, e.g. "America/New_York" or "Asia/Tokyo". */
export type TimeZone = string;

/**
 * An amount as a safe integer in the minor unit of its currency (`minorUnitDigits`): whole units for
 * JPY, cents for USD, fils for KWD. Never fractional; one currency per property, never converted.
 */
export type Money = number;

/** An ISO 4217 currency code, e.g. "JPY", "USD", "KWD". */
export type CurrencyCode = string;

/** How tax is rounded to the currency's minor unit, once per quote. */
export const TAX_ROUNDINGS = ['floor', 'half_up', 'ceil'] as const;
export type TaxRounding = (typeof TAX_ROUNDINGS)[number];

/**
 * A property's tax: its name in the site's locales, its rate, and whether rates and taxable fees
 * are entered with the tax included (the guest then pays exactly the entered prices).
 */
export interface TaxRule {
  name: LocalizedText;
  /** 1000 = 10%. */
  basisPoints: number;
  included: boolean;
  rounding: TaxRounding;
}

/**
 * A postal address as the country writes it. Formatting it is the site's job (formatAddress helps).
 */
export interface PostalAddress {
  /** ISO 3166-1 alpha-2, upper case. */
  countryCode: string;
  postalCode: string | null;
  /** State, province, prefecture, region... */
  administrativeArea: string | null;
  /** City or town. */
  locality: string | null;
  addressLine1: string;
  addressLine2: string | null;
}

/** A property's address, with optional other forms of it on one line by locale (e.g. romanized). */
export interface PropertyAddress extends PostalAddress {
  forms: LocalizedText | null;
}

export interface Stay {
  checkIn: IsoDate;
  /** Strictly after checkIn. */
  checkOut: IsoDate;
}

export interface Occupancy {
  adults: number;
  children: number;
  rooms: number;
}

/**
 * Cross-property tier classes, best first. A tier's guest-facing name is the property's own; the
 * class only lets search compare tiers of different properties.
 */
export const TIER_KINDS = ['suite', 'deluxe', 'superior', 'standard'] as const;
export type TierKind = (typeof TIER_KINDS)[number];

export const BOOKING_STATUSES = [
  'pending',
  'confirmed',
  'cancelled',
  'no_show',
  'checked_in',
  'checked_out',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export type HoldStatus = 'active' | 'converted' | 'released';
/** price_changed: the booking was refused because the price moved since the hold was made. */
export type HoldReleaseReason =
  'expired' | 'payment_failed' | 'guest_abandoned' | 'admin' | 'price_changed';
export type CancellationActor = 'guest' | 'admin' | 'system';

/**
 * Why a booking was cancelled. attempts_exhausted: maxPaymentDeclines reached. hold_expired: the
 * hold ran out before payment finished (including a wallet session the guest never completed).
 * hold_released: the hold was given back (releaseHold). inventory_lost: a late payment success found
 * the rooms gone. provider_error: the provider refused the payment with a non-retryable error.
 * staff_cancelled: cancelBooking.
 */
export const BOOKING_CANCELLATION_CODES = [
  'attempts_exhausted',
  'hold_expired',
  'hold_released',
  'inventory_lost',
  'provider_error',
  'staff_cancelled',
] as const;
export type BookingCancellationCode = (typeof BOOKING_CANCELLATION_CODES)[number];
export type FeeKind = 'per_stay' | 'per_night' | 'per_guest_night';
/**
 * The ISO 15924 code of the script a name is written in, as detectNameScript gives it: 'Latn',
 * 'Cyrl', 'Arab', 'Deva', 'Thai', 'Hang', 'Hani', ..., ISO 15924's code for a mix it names (Jpan,
 * Kore, Hrkt, Hanb), or Zyyy (undetermined) for any other mix.
 */
export type NameScript = string;

/**
 * Which name parts a site asks a guest for (settings.guestNames). latinForm 'required': every name
 * part not in Latin script needs a Latin-script form too (for a site whose guests must match a
 * passport, say); 'optional': a Latin form is kept when given and never asked for. familyName
 * 'optional': a guest with one name books with the given name alone.
 */
export interface GuestNameRules {
  latinForm: 'required' | 'optional';
  familyName: 'required' | 'optional';
}

export const DEFAULT_GUEST_NAME_RULES: GuestNameRules = {
  latinForm: 'optional',
  familyName: 'required',
};

/** One window of a cancellation policy: cancelling at least `hoursBeforeCheckIn` before check-in costs `chargeBasisPoints` (1/100 of a percent) of the total. */
export interface CancellationRule {
  hoursBeforeCheckIn: number;
  chargeBasisPoints: number;
}

/**
 * The structured policy stored on a booking at the moment it was made. Rules are ordered by
 * hoursBeforeCheckIn, largest first, and the charge never falls as check-in gets closer.
 */
export interface PolicySnapshot {
  version: 1;
  refundable: boolean;
  policyCode: string | null;
  /** Ordered by hoursBeforeCheckIn, largest first. Empty for non-refundable rates. */
  rules: CancellationRule[];
  /** The property's IANA time zone when the snapshot was taken. */
  timezone: TimeZone;
  checkIn: IsoDate;
  checkInTime: LocalTime;
  /** ISO 8601 instant of check-in: checkIn at checkInTime in timezone (localToInstant). */
  checkInAt: string;
}

export interface Page<T> {
  items: T[];
  /** Opaque cursor for the next page, or null at the end. */
  nextCursor: string | null;
}
