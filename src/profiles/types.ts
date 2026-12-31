import type {
  BookingStatus,
  CurrencyCode,
  IsoDate,
  Locale,
  Money,
  NameScript,
} from '../core/types.ts';

/** What a guest types at checkout. Names may be in any script. */
export interface GuestInput {
  givenName: string;
  /** May be left out when the site's settings.guestNames.familyName is 'optional'. */
  familyName?: string | null;
  /**
   * The name parts in Latin script, when they are in another. Asked for only when the site's
   * settings.guestNames.latinForm is 'required'; kept when given.
   */
  givenNameLatin?: string | null;
  familyNameLatin?: string | null;
  email: string;
  /**
   * Any common format: "+44 20 7946 0958", "020 7946 0958" with country GB, "+1 415 555 0123"...
   */
  phone: string;
  /** ISO 3166-1 alpha-2 used to read a national-format phone number. */
  phoneCountry?: string | null;
  /** One of the site's locales (settings.i18n.locales). */
  locale: Locale;
  marketingEmailConsent?: boolean;
  specialRequests?: string | null;
}

export interface ValidGuest {
  givenName: string;
  /** Null for a guest with one name, where the site allows it. */
  familyName: string | null;
  nameScript: NameScript;
  /** The part itself when it is in Latin script; null when it is not and none was given. */
  givenNameLatin: string | null;
  familyNameLatin: string | null;
  /** Trimmed and lower-cased. */
  email: string;
  phoneE164: string;
  phoneCountry: string;
  locale: Locale;
  marketingEmailConsent: boolean;
  specialRequests: string | null;
}

export interface GuestProfileView {
  id: string;
  email: string | null;
  givenName: string | null;
  familyName: string | null;
  nameScript: NameScript | null;
  givenNameLatin: string | null;
  familyNameLatin: string | null;
  phoneE164: string | null;
  phoneCountry: string | null;
  preferredLocale: Locale;
  marketingEmailConsent: boolean;
  marketingEmailConsentAt: Date | null;
  termsAcceptedAt: Date | null;
  /** The confirmed booking the details and consent last came from; null until one confirms. */
  detailsBookingId: string | null;
  anonymizedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ProfilePatch = Partial<
  Pick<
    ValidGuest,
    'givenName' | 'familyName' | 'givenNameLatin' | 'familyNameLatin' | 'phoneE164' | 'phoneCountry'
  >
> & { preferredLocale?: Locale };

/** Derived from bookings; never stored separately. */
export interface StayHistoryEntry {
  bookingId: string;
  reference: string;
  propertyId: string;
  checkIn: IsoDate;
  checkOut: IsoDate;
  nights: number;
  status: BookingStatus;
  currency: CurrencyCode;
  total: Money;
}

export type EraseOutcome = 'deleted' | 'anonymized';
