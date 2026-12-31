import { isActivePayment } from '../booking/attempts.ts';
import type { HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { IsoDate } from '../core/types.ts';
import type { HotelTx } from '../db/client.ts';
import { runTransaction } from '../db/tx.ts';
import type {
  EraseOutcome,
  GuestProfileView,
  ProfilePatch,
  StayHistoryEntry,
  ValidGuest,
} from './types.ts';
import { normalizeEmail, validateProfilePatch } from './validation.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENSURE_TRIES = 3;

/**
 * placeBooking's first transaction, before any payment: `INSERT ... ON CONFLICT (email) DO NOTHING`,
 * then select. A new profile gets the guest's names, phone and locale, with no consent and no terms
 * acceptance; an existing profile is never changed here (the email is unverified). Safe when two
 * first bookings for one email run at once. The row is held FOR KEY SHARE until the transaction
 * ends, so an erasure waits for this booking; when one erased the profile first, a new one is made.
 */
export async function ensureProfileForBooking(
  tx: HotelTx,
  guest: ValidGuest,
): Promise<GuestProfileView> {
  const orm = tx.orm.public;
  const email = normalizeEmail(guest.email);
  for (let attempt = 0; attempt < ENSURE_TRIES; attempt++) {
    await orm.GuestProfile.createAndCount(
      [
        {
          email,
          givenName: guest.givenName,
          familyName: guest.familyName,
          nameScript: guest.nameScript,
          givenNameLatin: guest.givenNameLatin,
          familyNameLatin: guest.familyNameLatin,
          phoneE164: guest.phoneE164,
          phoneCountry: guest.phoneCountry,
          preferredLocale: guest.locale,
        },
      ],
      { onConflict: 'skip', conflictOn: ['email'] },
    );
    // An erasure that committed meanwhile cleared the email, so the row no longer matches: insert again.
    const row = await orm.GuestProfile.where({ email }).forKeyShare().first();
    if (row) return toProfileView(row);
  }
  throw new HotelError('CONFLICT', 'The guest profile kept changing; try again');
}

/**
 * Inside the confirm transaction only (payment succeeded): copy the booking's guest details, locale,
 * terms acceptance and marketing consent onto the profile and set detailsBookingId to the booking.
 * marketingEmailConsentAt moves only when the consent value changes. An erased profile is returned
 * unchanged.
 */
export async function refreshProfileFromBooking(
  tx: HotelTx,
  input: { profileId: string; bookingId: string; guest: ValidGuest; now: Date },
): Promise<GuestProfileView> {
  const { profileId, bookingId, guest, now } = input;
  const current = await lockProfile(tx, profileId);
  if (current.anonymizedAt) return current;
  const row = await tx.orm.public.GuestProfile.where({ id: profileId }).updateFirst({
    givenName: guest.givenName,
    familyName: guest.familyName,
    nameScript: guest.nameScript,
    givenNameLatin: guest.givenNameLatin,
    familyNameLatin: guest.familyNameLatin,
    phoneE164: guest.phoneE164,
    phoneCountry: guest.phoneCountry,
    preferredLocale: guest.locale,
    termsAcceptedAt: now,
    marketingEmailConsent: guest.marketingEmailConsent,
    marketingEmailConsentAt:
      current.marketingEmailConsent === guest.marketingEmailConsent
        ? current.marketingEmailConsentAt
        : now,
    detailsBookingId: bookingId,
  });
  return toProfileView(required(row));
}

/** Throws PROFILE_NOT_FOUND. Returns an erased profile too (anonymizedAt set, personal fields null). */
export async function getProfile(deps: HotelDeps, profileId: string): Promise<GuestProfileView> {
  const row = UUID.test(profileId)
    ? await deps.db.orm.public.GuestProfile.where({ id: profileId }).first()
    : null;
  return toProfileView(required(row));
}

/** By normalized email; null when none (an erased profile has no email). */
export async function findProfileByEmail(
  deps: HotelDeps,
  email: string,
): Promise<GuestProfileView | null> {
  const normalized = normalizeEmail(email);
  if (normalized === '') return null;
  const row = await deps.db.orm.public.GuestProfile.where({ email: normalized }).first();
  return row ? toProfileView(row) : null;
}

/**
 * Validates the patch against the merged profile (validateProfilePatch, with the site's
 * settings.guestNames): a name part in the patch takes its Latin-script form from the patch only,
 * which the site's rules may require for a part not in Latin script. Throws
 * PROFILE_NOT_FOUND, VALIDATION_FAILED, or CONFLICT for an erased profile.
 */
export async function updateProfile(
  deps: HotelDeps,
  profileId: string,
  patch: ProfilePatch,
): Promise<GuestProfileView> {
  return runTransaction(deps.db, async (tx) => {
    const current = await lockLiveProfile(tx, profileId);
    const changes = validateProfilePatch(
      current,
      patch,
      deps.settings.i18n,
      deps.settings.guestNames,
    );
    if (Object.keys(changes).length === 0) return current;
    const row = await tx.orm.public.GuestProfile.where({ id: profileId }).updateFirst(changes);
    return toProfileView(required(row));
  });
}

/** marketingEmailConsentAt moves only when the value changes. Throws PROFILE_NOT_FOUND, or CONFLICT for an erased profile. */
export async function updateMarketingConsent(
  deps: HotelDeps,
  profileId: string,
  consent: boolean,
): Promise<GuestProfileView> {
  return runTransaction(deps.db, async (tx) => {
    const current = await lockLiveProfile(tx, profileId);
    if (current.marketingEmailConsent === consent) return current;
    const row = await tx.orm.public.GuestProfile.where({ id: profileId }).updateFirst({
      marketingEmailConsent: consent,
      marketingEmailConsentAt: deps.clock.now(),
    });
    return toProfileView(required(row));
  });
}

/**
 * The profile's bookings that were ever confirmed (so not pending, nor cancelled before payment),
 * latest check-in first. Throws PROFILE_NOT_FOUND.
 */
export async function getStayHistory(
  deps: HotelDeps,
  profileId: string,
): Promise<StayHistoryEntry[]> {
  await getProfile(deps, profileId);
  const rows = await deps.db.orm.public.Booking.where({ guestProfileId: profileId })
    .where((b) => b.confirmedAt.isNotNull())
    .orderBy([(b) => b.checkIn.desc(), (b) => b.createdAt.desc(), (b) => b.id.desc()])
    .select(
      'id',
      'reference',
      'propertyId',
      'checkIn',
      'checkOut',
      'nights',
      'status',
      'currency',
      'total',
    )
    .all();
  return rows.map((row) => ({
    bookingId: row.id,
    reference: row.reference,
    propertyId: row.propertyId,
    checkIn: row.checkIn as IsoDate,
    checkOut: row.checkOut as IsoDate,
    nights: row.nights,
    status: row.status,
    currency: row.currency,
    total: row.total,
  }));
}

/**
 * Privacy erasure, one transaction. Deletes a profile with no bookings. Otherwise: the profile's
 * personal fields and consent are cleared (guest_profile_anonymized); its bookings get anonymizedAt
 * with guest fields, specialRequests, marketing consent and staff's cancellation note cleared
 * (booking_anonymized), keeping amounts and dates; their OutboundMessages are redacted (toEmail
 * null, payload {}, lastError null, redactedAt; pending ones cancelled); their PaymentAttempts lose
 * providerResponse, providerReturn, errorMessage, action and paymentToken. Throws CONFLICT
 * (details.reason) while one of those messages is 'sending', a payment attempt is open or
 * unsettled, or a booking is pending or was made during the erasure; the caller retries later.
 * Throws PROFILE_NOT_FOUND.
 *
 * Locks: the bookings' Hold rows by id (as booking writers lock a Hold first), then the profile FOR
 * UPDATE (a first booking holding it FOR KEY SHARE finishes first, and none starts until commit),
 * then the messages and attempts, before any write.
 */
export async function eraseProfile(deps: HotelDeps, profileId: string): Promise<EraseOutcome> {
  if (!UUID.test(profileId)) throw notFound();
  return runTransaction(deps.db, async (tx) => {
    const orm = tx.orm.public;
    const before = await orm.Booking.where({ guestProfileId: profileId }).select('holdId').all();
    const holdIds = before.map((booking) => booking.holdId);
    if (holdIds.length > 0) {
      await orm.Hold.where((h) => h.id.in(holdIds))
        .orderBy((h) => h.id.asc())
        .forNoKeyUpdate()
        .select('id')
        .all();
    }
    const profile = await orm.GuestProfile.where({ id: profileId }).forUpdate().first();
    if (!profile) throw notFound();
    const bookings = await orm.Booking.where({ guestProfileId: profileId })
      .select('id', 'holdId', 'status')
      .all();
    if (bookings.length === 0) {
      await orm.GuestProfile.where({ id: profileId }).deleteFirst();
      return 'deleted';
    }
    const started = bookings.some((booking) => !holdIds.includes(booking.holdId));
    if (started) throw busy('booking_started');
    if (bookings.some((booking) => booking.status === 'pending')) throw busy('booking_pending');
    const bookingIds = bookings.map((booking) => booking.id);
    const messages = await orm.OutboundMessage.where((m) => m.bookingId.in(bookingIds))
      .forUpdate()
      .select('status')
      .all();
    if (messages.some((message) => message.status === 'sending')) throw busy('message_sending');
    const attempts = await orm.PaymentAttempt.where((a) => a.bookingId.in(bookingIds))
      .forUpdate()
      .select('status', 'retryable')
      .all();
    if (attempts.some(isActivePayment)) throw busy('payment_in_progress');

    const now = deps.clock.now();
    await orm.GuestProfile.where({ id: profileId }).updateFirst({
      email: null,
      givenName: null,
      familyName: null,
      nameScript: null,
      givenNameLatin: null,
      familyNameLatin: null,
      phoneE164: null,
      phoneCountry: null,
      marketingEmailConsent: false,
      marketingEmailConsentAt: null,
      anonymizedAt: profile.anonymizedAt ?? now,
    });
    await orm.Booking.where({ guestProfileId: profileId, anonymizedAt: null }).updateAndCount({
      guestGivenName: null,
      guestFamilyName: null,
      guestGivenNameLatin: null,
      guestFamilyNameLatin: null,
      guestEmail: null,
      guestPhoneE164: null,
      specialRequests: null,
      marketingEmailConsent: false,
      cancellationReason: null,
      anonymizedAt: now,
    });
    const redaction = { toEmail: null, payload: {}, lastError: null, redactedAt: now };
    const unredacted = orm.OutboundMessage.where((m) => m.bookingId.in(bookingIds)).where({
      redactedAt: null,
    });
    await unredacted.where({ status: 'pending' }).updateAndCount({
      ...redaction,
      status: 'cancelled',
    });
    await unredacted.updateAndCount(redaction);
    await orm.PaymentAttempt.where((a) => a.bookingId.in(bookingIds)).updateAndCount({
      providerResponse: null,
      providerReturn: null,
      errorMessage: null,
      action: null,
      paymentToken: null,
    });
    return 'anonymized';
  });
}

/** Only the view's fields, whatever else the row carries. */
function toProfileView(row: GuestProfileView): GuestProfileView {
  return {
    id: row.id,
    email: row.email,
    givenName: row.givenName,
    familyName: row.familyName,
    nameScript: row.nameScript,
    givenNameLatin: row.givenNameLatin,
    familyNameLatin: row.familyNameLatin,
    phoneE164: row.phoneE164,
    phoneCountry: row.phoneCountry,
    preferredLocale: row.preferredLocale,
    marketingEmailConsent: row.marketingEmailConsent,
    marketingEmailConsentAt: row.marketingEmailConsentAt,
    termsAcceptedAt: row.termsAcceptedAt,
    detailsBookingId: row.detailsBookingId,
    anonymizedAt: row.anonymizedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function lockProfile(tx: HotelTx, profileId: string): Promise<GuestProfileView> {
  if (!UUID.test(profileId)) throw notFound();
  const row = await tx.orm.public.GuestProfile.where({ id: profileId }).forNoKeyUpdate().first();
  return toProfileView(required(row));
}

async function lockLiveProfile(tx: HotelTx, profileId: string): Promise<GuestProfileView> {
  const profile = await lockProfile(tx, profileId);
  if (profile.anonymizedAt) throw new HotelError('CONFLICT', 'The guest profile was erased');
  return profile;
}

function required<T>(row: T | null): T {
  if (row === null) throw notFound();
  return row;
}

function notFound(): HotelError {
  return new HotelError('PROFILE_NOT_FOUND', 'Guest profile not found');
}

function busy(reason: string): HotelError {
  return new HotelError('CONFLICT', 'The guest has a booking, payment or email in progress', {
    reason,
  });
}
