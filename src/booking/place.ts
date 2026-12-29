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
 * hold -> payment -> confirm, as in docs/architecture.md "Bookings and payments". Validates the guest,
 * requires acceptTerms, re-quotes and refuses with PRICE_CHANGED if the total moved since the hold.
 * Transaction 1 locks the Hold row (FOR NO KEY UPDATE); a hold that already has a booking makes this
 * call act as retryPayment. Otherwise it writes the pending Booking (reference retried on collision),
 * creates the guest profile if missing (never overwrites one), stores the policy snapshot and text,
 * writes attempt 1 as 'pending' and extends the hold to at least now + paymentGraceSeconds.
 * Then authorize outside any transaction with key paymentIdempotencyKey(bookingId, 'authorize', n).
 * success: confirm (conversion protocol, profile refresh, confirmation email), then capture unless
 * the authorize reported 'captured'. action_required: booking pending, hold kept.
 * declined: hold kept; the declined attempt after settings.maxPaymentDeclines - 1 cancels the
 * booking and releases the hold. timeout / retryable error: booking pending, hold kept.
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
 * For a pending booking. A 'pending' last attempt younger than paymentAttemptStaleSeconds throws
 * PAYMENT_IN_PROGRESS. A 'requires_action' attempt is looked up with retrieve() and returns its action
 * again while the guest has not finished. A stale 'pending', 'timed_out' or retryable 'failed' attempt
 * is looked up with retrieve(), then resent with the same key. A declined last attempt starts attempt
 * n+1 with a new key (method may change). Every authorize call extends the hold as in placeBooking.
 * Throws BOOKING_STATE_INVALID for non-pending bookings.
 */
export async function retryPayment(
  _deps: PaymentDeps,
  _input: RetryPaymentInput,
): Promise<PlaceBookingResult> {
  return notImplemented('retryPayment');
}

/**
 * Background settlement of every unsettled attempt older than paymentAttemptStaleSeconds (or open
 * 'requires_action'): authorizations of pending bookings, captures of confirmed bookings, refunds and
 * cancel_authorizations of cancelled bookings. Each is looked up with retrieve(), then resent with the
 * same key. A late authorize success confirms through the conversion protocol (re-allocating
 * released nights when they are still free) or, when the rooms are gone, cancels the booking with
 * reason inventory_lost and undoes the payment (cancel_authorization, or refund when captured).
 * refundedYen and paidYen change only on a success. `bookingId` limits it to one booking.
 */
export async function resolvePendingPayments(
  _deps: PaymentDeps,
  _options?: ResolveOptions,
): Promise<ResolveResult> {
  return notImplemented('resolvePendingPayments');
}
