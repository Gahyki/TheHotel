import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { BookingView, CancelBookingInput, CancelBookingResult, PaymentDeps } from './types.ts';

/** Throws BOOKING_NOT_FOUND. */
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
 * Applies the stored policy at clock.now(), refunds paid - fee through the port
 * (key paymentIdempotencyKey(id, 'refund', n)), releases the nights, enqueues the cancellation email.
 * A pending booking's authorization is cancelled instead. Throws BOOKING_STATE_INVALID.
 */
export async function cancelBooking(
  _deps: PaymentDeps,
  _input: CancelBookingInput,
): Promise<CancelBookingResult> {
  return notImplemented('cancelBooking');
}

export async function checkInBooking(_deps: HotelDeps, _bookingId: string): Promise<BookingView> {
  return notImplemented('checkInBooking');
}

export async function checkOutBooking(_deps: HotelDeps, _bookingId: string): Promise<BookingView> {
  return notImplemented('checkOutBooking');
}

/** Allowed from the check-in date (Asia/Tokyo) onward. The rooms are not released; the stay is charged per policy. */
export async function markNoShow(_deps: HotelDeps, _bookingId: string): Promise<BookingView> {
  return notImplemented('markNoShow');
}
