import type { BookingView, PublicBookingView } from './types.ts';

/** Drops contact details, payment attempts and staff's note: what any public route returns. */
export function toPublicBookingView(view: BookingView): PublicBookingView {
  const {
    guest,
    guestProfileId: _profile,
    specialRequests: _requests,
    payment,
    cancellation,
    ...rest
  } = view;
  return {
    ...rest,
    guest: {
      givenName: guest.givenName,
      familyName: guest.familyName,
      givenNameLatin: guest.givenNameLatin,
      familyNameLatin: guest.familyNameLatin,
    },
    payment: {
      method: payment.method,
      paidAmount: payment.paidAmount,
      refundedAmount: payment.refundedAmount,
      declines: payment.declines,
    },
    cancellation: cancellation && {
      by: cancellation.by,
      code: cancellation.code,
      fee: cancellation.fee,
      at: cancellation.at,
    },
  };
}
