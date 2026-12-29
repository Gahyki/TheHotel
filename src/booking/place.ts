import { notImplemented } from '../core/errors.ts';
import type {
  PaymentDeps,
  PlaceBookingInput,
  PlaceBookingResult,
  ResolveOptions,
  ResolveResult,
  RetryPaymentInput,
} from './types.ts';

/**
 * hold -> payment -> confirm, as in docs/architecture.md "Bookings and payments". Validates the guest
 * and requires acceptTerms. Transaction 1 locks the Hold row (FOR NO KEY UPDATE) first: a hold that
 * already has a booking makes this call act as retryPayment for it, before any other check, so a
 * resent request answers 'confirmed' or 'failed' for a settled booking. Otherwise the hold must be
 * active and unexpired, and a re-quote that moved the total refuses with PRICE_CHANGED. It writes the
 * pending Booking (reference drawn again on collision), creates the guest profile if missing (never
 * overwrites one), stores the policy snapshot and text, writes attempt 1 as 'pending' and extends
 * the hold to at least now + paymentGraceSeconds.
 * Then authorize outside any transaction with key paymentIdempotencyKey(bookingId, 'authorize', n).
 * success: confirm (conversion protocol, profile refresh, confirmation email), then capture unless
 * the authorize reported 'captured'. action_required: booking pending, hold kept.
 * declined: hold kept; the declined attempt after settings.maxPaymentDeclines - 1 cancels the
 * booking (attempts_exhausted) and releases the hold. timeout / retryable error: booking pending,
 * hold kept. Non-retryable error: the booking is cancelled (provider_error) and the hold released.
 * Attempt status changes are compare-and-set (`WHERE status = <expected>`): one settler wins.
 * Throws PAYMENT_IN_PROGRESS while an attempt is 'pending' and younger than paymentAttemptStaleSeconds.
 */
export async function placeBooking(
  _deps: PaymentDeps,
  _input: PlaceBookingInput,
): Promise<PlaceBookingResult> {
  return notImplemented('placeBooking');
}

/**
 * Idempotent for settled bookings: a confirmed booking (or one past it: checked_in, checked_out,
 * no_show) answers { outcome: 'confirmed' } and a cancelled one { outcome: 'failed', reason: its
 * cancellation code }, with no port call. For a pending booking: a 'pending' last attempt younger
 * than paymentAttemptStaleSeconds throws PAYMENT_IN_PROGRESS. A 'requires_action' attempt first
 * stores input.providerReturn on it (compare-and-set, when given), then asks retrieve() with the
 * attempt's providerReference, method, amount and stored providerReturn: still action_required
 * returns the action again while the hold is unexpired, and ends the attempt as the resolver does
 * once it has expired. A stale 'pending', 'timed_out' or retryable 'failed' attempt is looked up
 * with retrieve(), then resent with the same key. A declined last attempt starts attempt n+1 with a
 * new key (method may change). Every authorize call extends the hold as in placeBooking.
 */
export async function retryPayment(
  _deps: PaymentDeps,
  _input: RetryPaymentInput,
): Promise<PlaceBookingResult> {
  return notImplemented('retryPayment');
}

/**
 * Background settlement of every unsettled attempt and every open one older than
 * paymentAttemptStaleSeconds ('requires_action' at any age): authorizations of pending bookings,
 * captures of confirmed bookings, refunds and cancel_authorizations of cancelled bookings. Each is
 * looked up with retrieve() (with the attempt's providerReference, method, amount and stored
 * providerReturn), then resent with the same key. A late authorize success confirms through the
 * conversion protocol (re-allocating released nights when they are still free) or, when the rooms
 * are gone, cancels the booking with reason inventory_lost and undoes the payment
 * (cancel_authorization, or refund when captured).
 * Abandoned action: a 'requires_action' authorize whose hold has expired and that retrieve still
 * reports as action_required ends in one transaction (Hold, then days): the attempt becomes
 * 'failed' (errorCode 'action_expired', not retryable), the booking is cancelled (actor system,
 * code hold_expired), the hold and its nights are released, and a 'pending' cancel_authorization
 * for the attempt's providerReference is written; then cancelAuthorization expires the provider
 * session. When that cancel does not succeed, retrieve on the authorize key decides: a success is a
 * late success on a cancelled booking and is undone (refund when captured, a new
 * cancel_authorization otherwise).
 * refundedYen and paidYen change only on a success. `bookingId` limits it to one booking.
 */
export async function resolvePendingPayments(
  _deps: PaymentDeps,
  _options?: ResolveOptions,
): Promise<ResolveResult> {
  return notImplemented('resolvePendingPayments');
}
