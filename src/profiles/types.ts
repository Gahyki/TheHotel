import type { BookingStatus, IsoDate, Locale, NameScript, Yen } from '../core/types.ts';

/** What a guest types at checkout. Names may be in any script. */
export interface GuestInput {
  givenName: string;
  familyName: string;
  /** Required when the native name is not Latin script (as on a passport). */
  givenNameLatin?: string | null;
  familyNameLatin?: string | null;
  email: string;
  /** Any common format; "+81 90-1234-5678", "090-1234-5678" with country JP, "+886 912 345 678"... */
  phone: string;
  /** ISO 3166-1 alpha-2 used to read a national-format phone number. */
  phoneCountry?: string | null;
  locale: Locale;
  marketingEmailConsent?: boolean;
  specialRequests?: string | null;
}

export interface ValidGuest {
  givenName: string;
  familyName: string;
  nameScript: NameScript;
  givenNameLatin: string;
  familyNameLatin: string;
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
  totalYen: Yen;
}

export type EraseOutcome = 'deleted' | 'anonymized';
