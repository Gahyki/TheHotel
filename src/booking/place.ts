import { notImplemented } from '../core/errors.ts';
import type {
  PaymentDeps,
  PlaceBookingInput,
  PlaceBookingResult,
  ResolveResult,
  RetryPaymentInput,
} from './types.ts';

/**
 * hold -> payment -> confirm. Validates the guest, requires acceptTerms, re-quotes and refuses
 * with PRICE_CHANGED if the total moved since the hold. Writes a pending Booking, upserts the guest
 * profile, stores the policy snapshot and its text in the guest's locale, then authorizes outside any
 * transaction with key paymentIdempotencyKey(bookingId, 'authorize', attemptNo).
 * success: converts the hold (allocations move to the booking), confirms, enqueues the confirmation
 * email, then captures. declined: hold kept; after settings.maxPaymentDeclines the booking is cancelled
 * and the hold released. timeout / retryable error: booking stays pending, hold kept.
 * A second call for the same hold neither books nor charges twice: it acts as retryPayment.
 */
export async function placeBooking(
  _deps: PaymentDeps,
  _input: PlaceBookingInput,
): Promise<PlaceBookingResult> {
  return notImplemented('placeBooking');
}

/**
 * For a pending booking. An unsettled last attempt is first looked up with retrieve(), then resent
 * with the same key; a declined last attempt starts attempt n+1 with a new key (method may change).
 * Throws BOOKING_STATE_INVALID for non-pending bookings.
 */
export async function retryPayment(
  _deps: PaymentDeps,
  _input: RetryPaymentInput,
): Promise<PlaceBookingResult> {
  return notImplemented('retryPayment');
}

/**
 * Background settlement: unsettled authorizations of pending bookings (retrieve, then resend the same
 * key) and confirmed bookings whose capture has not succeeded. A late success whose rooms are gone is
 * cancelled at the provider and the booking cancelled with reason inventory_lost.
 */
export async function resolvePendingPayments(
  _deps: PaymentDeps,
  _options?: { limit?: number },
): Promise<ResolveResult> {
  return notImplemented('resolvePendingPayments');
}
