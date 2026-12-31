import type {
  BookingCancellationCode,
  CancellationActor,
  IsoDate,
  Locale,
  PolicySnapshot,
} from '../core/types.ts';
import type { HotelQueryable } from '../db/client.ts';
import type { PaymentAction } from '../payments/port.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { type AttemptRow, listAttempts, sortAttempts } from './attempts.ts';
import type { BookingRow } from './records.ts';
import type { BookingView, PaymentAttemptView } from './types.ts';

export function toAttemptView(attempt: AttemptRow): PaymentAttemptView {
  return {
    operation: attempt.operation,
    attemptNo: attempt.attemptNo,
    method: attempt.method,
    status: attempt.status,
    amount: attempt.amount,
    currency: attempt.currency,
    declineCode: attempt.declineCode,
    errorCode: attempt.errorCode,
    retryable: attempt.retryable,
    action: (attempt.action as PaymentAction | null) ?? null,
    requestedAt: attempt.requestedAt,
    completedAt: attempt.completedAt,
  };
}

export function toBookingView(
  booking: BookingRow,
  hold: { expiresAt: Date },
  attempts: readonly AttemptRow[],
): BookingView {
  const sorted = sortAttempts(attempts);
  return {
    id: booking.id,
    reference: booking.reference,
    status: booking.status,
    propertyId: booking.propertyId,
    roomTypeId: booking.roomTypeId,
    ratePlanId: booking.ratePlanId,
    holdId: booking.holdId,
    guestProfileId: booking.guestProfileId,
    stay: { checkIn: booking.checkIn as IsoDate, checkOut: booking.checkOut as IsoDate },
    nights: booking.nights,
    occupancy: { adults: booking.adults, children: booking.children, rooms: booking.rooms },
    locale: booking.locale as Locale,
    guest: {
      givenName: booking.guestGivenName,
      familyName: booking.guestFamilyName,
      givenNameLatin: booking.guestGivenNameLatin,
      familyNameLatin: booking.guestFamilyNameLatin,
      email: booking.guestEmail,
      phoneE164: booking.guestPhoneE164,
    },
    specialRequests: booking.specialRequests,
    currency: booking.currency,
    quote: booking.priceBreakdown as unknown as PriceQuote,
    policy: {
      text: booking.policyText,
      locale: booking.policyLocale as Locale,
      snapshot: booking.policySnapshot as unknown as PolicySnapshot,
    },
    checkInAt: booking.checkInAt,
    holdExpiresAt: booking.status === 'pending' ? hold.expiresAt : null,
    payment: {
      method: booking.paymentMethod,
      paidAmount: booking.paidAmount,
      refundedAmount: booking.refundedAmount,
      declines: attempts.filter((a) => a.operation === 'authorize' && a.status === 'declined')
        .length,
      attempts: sorted.map(toAttemptView),
    },
    cancellation:
      booking.status === 'cancelled' && booking.cancelledAt
        ? {
            by: booking.cancelledBy as CancellationActor,
            code: booking.cancellationCode as BookingCancellationCode,
            reason: booking.cancellationReason,
            fee: booking.cancellationFee,
            at: booking.cancelledAt,
          }
        : null,
    createdAt: booking.createdAt,
    confirmedAt: booking.confirmedAt,
    checkedInAt: booking.checkedInAt,
    checkedOutAt: booking.checkedOutAt,
    noShowAt: booking.noShowAt,
  };
}

export async function loadBookingView(
  db: HotelQueryable,
  where: { id: string } | { reference: string },
): Promise<BookingView | null> {
  const booking = await db.orm.public.Booking.where(where).first();
  return booking ? viewOfBooking(db, booking) : null;
}

/** The view of a booking row already read: its hold's expiry and attempts are read now. */
export async function viewOfBooking(db: HotelQueryable, booking: BookingRow): Promise<BookingView> {
  const hold = await db.orm.public.Hold.where({ id: booking.holdId }).select('expiresAt').first();
  if (!hold) throw new Error(`booking ${booking.id} has no hold`);
  return toBookingView(booking, hold, await listAttempts(db, booking.id));
}
