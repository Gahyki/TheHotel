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

/** Inside the booking transaction: find by normalized email or create; refresh details; record terms acceptance and consent. */
export async function upsertProfileForBooking(
  _tx: HotelTx,
  _guest: ValidGuest,
  _now: Date,
): Promise<GuestProfileView> {
  return notImplemented('upsertProfileForBooking');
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
 * Privacy erasure. Deletes a profile with no bookings; otherwise clears its personal data and the
 * guest details on its bookings, keeping the bookings (amounts, dates) for accounting.
 */
export async function eraseProfile(_deps: HotelDeps, _profileId: string): Promise<EraseOutcome> {
  return notImplemented('eraseProfile');
}
