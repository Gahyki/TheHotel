import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { HotelTx } from '../db/client.ts';
import type {
  EraseOutcome,
  GuestProfileView,
  ProfilePatch,
  StayHistoryEntry,
  ValidGuest,
} from './types.ts';

/**
 * placeBooking's first transaction, before any payment: `INSERT ... ON CONFLICT (email) DO NOTHING`,
 * then select. A new profile gets the guest's names, phone and locale, with no consent and no terms
 * acceptance; an existing profile is never changed here (the email is unverified). Safe when two
 * first bookings for one email run at once.
 */
export async function ensureProfileForBooking(
  _tx: HotelTx,
  _guest: ValidGuest,
): Promise<GuestProfileView> {
  return notImplemented('ensureProfileForBooking');
}

/**
 * Inside the confirm transaction only (payment succeeded): copy the booking's guest details, locale,
 * terms acceptance and marketing consent onto the profile and set detailsBookingId to the booking.
 * marketingEmailConsentAt moves only when the consent value changes.
 */
export async function refreshProfileFromBooking(
  _tx: HotelTx,
  _input: { profileId: string; bookingId: string; guest: ValidGuest; now: Date },
): Promise<GuestProfileView> {
  return notImplemented('refreshProfileFromBooking');
}

/** Throws PROFILE_NOT_FOUND. */
export async function getProfile(_deps: HotelDeps, _profileId: string): Promise<GuestProfileView> {
  return notImplemented('getProfile');
}

export async function findProfileByEmail(
  _deps: HotelDeps,
  _email: string,
): Promise<GuestProfileView | null> {
  return notImplemented('findProfileByEmail');
}

export async function updateProfile(
  _deps: HotelDeps,
  _profileId: string,
  _patch: ProfilePatch,
): Promise<GuestProfileView> {
  return notImplemented('updateProfile');
}

export async function updateMarketingConsent(
  _deps: HotelDeps,
  _profileId: string,
  _consent: boolean,
): Promise<GuestProfileView> {
  return notImplemented('updateMarketingConsent');
}

export async function getStayHistory(
  _deps: HotelDeps,
  _profileId: string,
): Promise<StayHistoryEntry[]> {
  return notImplemented('getStayHistory');
}

/**
 * Privacy erasure, one transaction. Deletes a profile with no bookings. Otherwise: the profile's
 * personal fields and consent are cleared (guest_profile_anonymized); its bookings get anonymizedAt
 * with guest fields and specialRequests cleared (booking_anonymized), keeping amounts and dates;
 * their OutboundMessages are redacted (toEmail null, payload {}, redactedAt; pending ones cancelled);
 * their PaymentAttempts lose providerResponse and providerReturn. Throws CONFLICT while one of
 * those messages is 'sending' or a payment attempt is open or unsettled; the caller retries later.
 */
export async function eraseProfile(_deps: HotelDeps, _profileId: string): Promise<EraseOutcome> {
  return notImplemented('eraseProfile');
}
