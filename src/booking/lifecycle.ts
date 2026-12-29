import type { VerifiedAdmin } from '../admin/types.ts';
import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { BookingView, CancelBookingInput, CancelBookingResult, PaymentDeps } from './types.ts';

/** Server-side; holds the guest's contact details. Public routes return toPublicBookingView(view). Throws BOOKING_NOT_FOUND. */
export async function getBooking(_deps: HotelDeps, _bookingId: string): Promise<BookingView> {
  return notImplemented('getBooking');
}

export async function findBookingByReference(
  _deps: HotelDeps,
  _reference: string,
): Promise<BookingView | null> {
  return notImplemented('findBookingByReference');
}

/** What cancelling now would cost, from the stored snapshot, in Asia/Tokyo. */
export async function previewCancellation(
  _deps: HotelDeps,
  _bookingId: string,
): Promise<CancellationEvaluation> {
  return notImplemented('previewCancellation');
}

/**
 * Staff cancellation. Throws PAYMENT_IN_PROGRESS while an attempt of the booking is open or
 * unsettled, BOOKING_STATE_INVALID from other states. One transaction (Hold, then InventoryDay
 * locks): status cancelled (actor admin, code staff_cancelled, reason as staff's note), the stored
 * policy evaluated at clock.now(), nights released, a 'pending'
 * refund attempt (key paymentIdempotencyKey(id, 'refund', n), amount evaluation.refundYen) when
 * money is owed back, or a 'pending' cancel_authorization when an authorization was never captured,
 * and the cancellation email queued. Then the port call; its result settles the attempt, and
 * refundedYen moves only on success. A timeout or retryable error is left to resolvePendingPayments;
 * a non-retryable error stays visible on the booking's attempts.
 */
export async function cancelBooking(
  _deps: PaymentDeps,
  _input: CancelBookingInput,
): Promise<CancelBookingResult> {
  return notImplemented('cancelBooking');
}

export async function checkInBooking(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
  _bookingId: string,
): Promise<BookingView> {
  return notImplemented('checkInBooking');
}

export async function checkOutBooking(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
  _bookingId: string,
): Promise<BookingView> {
  return notImplemented('checkOutBooking');
}

/** Allowed from the check-in date (Asia/Tokyo) onward. The rooms are not released; the stay is charged per policy. */
export async function markNoShow(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
  _bookingId: string,
): Promise<BookingView> {
  return notImplemented('markNoShow');
}
