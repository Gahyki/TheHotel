import type { BookingView, PublicBookingView } from './types.ts';

/** Drops contact details and payment attempts, for anything a public route returns. */
export function toPublicBookingView(view: BookingView): PublicBookingView {
  const { guest, guestProfileId: _profile, specialRequests: _requests, payment, ...rest } = view;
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
      paidYen: payment.paidYen,
      refundedYen: payment.refundedYen,
      declines: payment.declines,
    },
  };
}
