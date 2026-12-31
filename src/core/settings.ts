import { type I18nSettings, validateI18nSettings } from '../i18n/i18n.ts';
import {
  DEFAULT_GUEST_NAME_RULES,
  type GuestNameRules,
  type IsoDate,
  type Locale,
  type LocalizedText,
  type PropertyAddress,
} from './types.ts';

/** What a booking's payment description may say: nothing about the guest. */
export interface PaymentDescriptionInput {
  reference: string;
  propertyName: LocalizedText;
  checkIn: IsoDate;
  checkOut: IsoDate;
}

export interface HotelSettings {
  /**
   * The site's languages: BCP 47 locales, the default, extra fallbacks and messages that replace or
   * add to the shipped catalogs. The same object builds the browser's I18n (createI18n).
   */
  i18n: I18nSettings;
  /**
   * Payment method ids the site registers (its adapters' names, e.g. 'card', 'bank_transfer'):
   * a lower-case letter, then lower-case letters, digits, _ or -, at most 32 characters, at least
   * one. A booking may use only these. There is no default: a site always lists its own.
   */
  paymentMethods: readonly string[];
  /**
   * Which name parts a guest gives: a Latin-script form of a name in another script ('required'
   * or 'optional', the default) and the family name ('required', the default, or 'optional' for
   * guests with one name). The browser passes the same rules to validateGuestInput.
   */
  guestNames: GuestNameRules;
  /**
   * The property's address on one line for a reader of `locale`, where the property has no
   * addressForms entry for that language: emails take it (BookingMessagePayload.propertyAddress).
   * Null: formatAddress in DEFAULT_ADDRESS_ORDER, a neutral order and not any country's, so a site
   * whose properties' countries write addresses another way passes each country's order here.
   */
  formatPropertyAddress: ((address: PropertyAddress, locale: Locale) => string) | null;
  /**
   * AuthorizeRequest.description for a booking (often shown on the guest's statement or wallet),
   * worked out once when the booking is placed and stored, so every send of a key carries the same.
   * Null: the property's name in the default locale and the dates, "Example Bay Suites, 2028-02-28 –
   * 2028-03-01".
   */
  paymentDescription: ((booking: PaymentDescriptionInput) => string) | null;
  /**
   * How long a hold keeps rooms out of sale while the guest pays. A booking's payment keeps them at
   * most this plus paymentGraceSeconds after it was placed (Booking.paymentDeadline).
   */
  holdMinutes: number;
  /** Rooms one hold may take. */
  maxRoomsPerHold: number;
  /**
   * Active, unexpired holds one client (see clientIpHeader) may have at once; HOLD_LIMIT_REACHED
   * beyond.
   */
  maxActiveHoldsPerClient: number;
  /** Declined payment attempts allowed per booking before its hold is released. */
  maxPaymentDeclines: number;
  /**
   * Each authorize call keeps the hold's rooms until at least now + this, never past the booking's
   * paymentDeadline; a call that would have less than paymentAttemptStaleSeconds is not made (the
   * booking is cancelled, hold_expired), so a payment in flight never loses its rooms to expiry. At
   * least paymentAttemptStaleSeconds (resolveSettings checks).
   */
  paymentGraceSeconds: number;
  /**
   * A pending attempt younger than this is still in flight: retries get PAYMENT_IN_PROGRESS and the
   * resolver leaves it alone. Must exceed the payment adapters' own request timeout.
   */
  paymentAttemptStaleSeconds: number;
  maxStayNights: number;
  /** How far ahead (in days from today in the property's time zone) check-in may be. */
  bookingHorizonDays: number;
  /**
   * Rooms left at or below which a room type may be labelled scarce, once some of its rooms are
   * taken.
   */
  scarcityThreshold: number;
  /**
   * Request header that holds exactly the client IP, set by the consumer's host and not forgeable by
   * the client. Null turns the per-client hold cap off (development only).
   */
  clientIpHeader: string | null;
  /**
   * Key of the HMAC that turns a client IP into Hold.clientKey, so a stored key cannot be reversed to
   * the IP. Required (at least 32 characters) whenever clientIpHeader is set.
   */
  clientKeySecret: string | null;
}

export const DEFAULT_SETTINGS: HotelSettings = {
  i18n: { locales: ['en'], defaultLocale: 'en' },
  paymentMethods: [],
  guestNames: DEFAULT_GUEST_NAME_RULES,
  formatPropertyAddress: null,
  paymentDescription: null,
  holdMinutes: 15,
  maxRoomsPerHold: 4,
  maxActiveHoldsPerClient: 3,
  maxPaymentDeclines: 3,
  paymentGraceSeconds: 300,
  paymentAttemptStaleSeconds: 120,
  maxStayNights: 30,
  // About 18 months.
  bookingHorizonDays: 540,
  scarcityThreshold: 2,
  clientIpHeader: null,
  clientKeySecret: null,
};

export const MIN_CLIENT_KEY_SECRET_LENGTH = 32;
export const PAYMENT_METHOD_ID = /^[a-z][a-z0-9_-]{0,31}$/;

// The smallest value each count takes: a horizon of 0 days sells today only.
const COUNTS = {
  holdMinutes: 1,
  maxRoomsPerHold: 1,
  maxActiveHoldsPerClient: 1,
  maxPaymentDeclines: 1,
  paymentGraceSeconds: 1,
  paymentAttemptStaleSeconds: 1,
  maxStayNights: 1,
  bookingHorizonDays: 0,
  scarcityThreshold: 0,
} as const satisfies Partial<Record<keyof HotelSettings, number>>;

const NAME_RULE_VALUES = {
  latinForm: ['required', 'optional'],
  familyName: ['required', 'optional'],
} as const;

/**
 * The defaults with the overrides over them; an override given as undefined keeps its default.
 * Throws when clientIpHeader is set without a clientKeySecret of at least 32 characters, when
 * paymentAttemptStaleSeconds exceeds paymentGraceSeconds (a crashed authorize would lose its rooms
 * before it may be sent again), for a count that is not a safe integer of at least its minimum (1,
 * or 0 for bookingHorizonDays and scarcityThreshold), for i18n settings validateI18nSettings
 * refuses, when no payment method is listed (so a missing setting fails at startup, not at
 * checkout), for a payment method id that is not one or is listed twice, for guestNames rules it
 * does not know and for a hook that is neither a function nor null. Locales come back canonical
 * ("zh-cn" is zh-CN).
 */
export function resolveSettings(overrides: Partial<HotelSettings> = {}): HotelSettings {
  const given = Object.entries(overrides).filter(([, value]) => value !== undefined);
  const settings: HotelSettings = { ...DEFAULT_SETTINGS, ...Object.fromEntries(given) };
  for (const [name, min] of Object.entries(COUNTS)) {
    const value: unknown = settings[name as keyof typeof COUNTS];
    if (!Number.isSafeInteger(value) || (value as number) < min) {
      throw new Error(`${name} must be an integer of at least ${min}`);
    }
  }
  settings.i18n = validateI18nSettings(settings.i18n);
  const methods = settings.paymentMethods;
  if (!Array.isArray(methods) || methods.some((id) => !PAYMENT_METHOD_ID.test(id))) {
    throw new Error(`paymentMethods must be ids matching ${PAYMENT_METHOD_ID}`);
  }
  if (methods.length === 0) {
    throw new Error("paymentMethods must list the site's payment method ids (at least one)");
  }
  if (new Set(methods).size !== methods.length) throw new Error('paymentMethods has duplicates');
  settings.guestNames = { ...DEFAULT_GUEST_NAME_RULES, ...settings.guestNames };
  for (const [rule, values] of Object.entries(NAME_RULE_VALUES)) {
    const value = settings.guestNames[rule as keyof GuestNameRules];
    if (!(values as readonly string[]).includes(value)) {
      throw new Error(`guestNames.${rule} must be ${values.join(' or ')}`);
    }
  }
  for (const hook of ['formatPropertyAddress', 'paymentDescription'] as const) {
    if (settings[hook] !== null && typeof settings[hook] !== 'function') {
      throw new Error(`${hook} must be a function or null`);
    }
  }
  if (settings.paymentAttemptStaleSeconds > settings.paymentGraceSeconds) {
    throw new Error('paymentAttemptStaleSeconds must not exceed paymentGraceSeconds');
  }
  if (
    settings.clientIpHeader &&
    (settings.clientKeySecret ?? '').length < MIN_CLIENT_KEY_SECRET_LENGTH
  ) {
    throw new Error(
      `clientKeySecret of at least ${MIN_CLIENT_KEY_SECRET_LENGTH} characters is required when clientIpHeader is set`,
    );
  }
  return settings;
}
