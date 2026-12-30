import type { ErrorCode } from '../../core/errors.ts';
import type { DeclineCode } from '../../payments/port.ts';
import type { PolicyCopy } from '../catalog.ts';

export const errors: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'Some details are missing or not valid. Please check the highlighted fields.',
  DATE_INVALID: 'That date does not exist. Please pick a date from the calendar.',
  TIME_INVALID: 'That time is not valid. Please use the 24-hour HH:MM format.',
  STAY_CHECKOUT_NOT_AFTER_CHECKIN: 'Check-out must be at least one day after check-in.',
  STAY_IN_PAST:
    'Check-in cannot be in the past. You can book from today (local time at the property).',
  STAY_TOO_LONG: 'This stay is longer than we can book online. Please choose fewer nights.',
  STAY_TOO_FAR_AHEAD:
    'We are not taking bookings that far ahead yet. Please choose an earlier date.',
  OCCUPANCY_INVALID: 'Please check the number of guests and rooms.',
  NAME_INVALID: 'Please enter a valid name.',
  NAME_ROMANIZATION_REQUIRED:
    'Please also enter your name in Latin letters, as it appears on your passport.',
  EMAIL_INVALID: 'Please enter a valid email address.',
  PHONE_INVALID: 'Please enter a valid phone number with its country code, for example +44.',
  CANCELLATION_RULES_INVALID:
    'This cancellation policy is not valid. Please check the hours and the charge of each window.',
  TIER_LADDER_INVALID:
    'The room tiers are not in a valid order. Rank them from the top, without gaps.',
  PROPERTY_NOT_FOUND: 'We could not find this property.',
  ROOM_TYPE_NOT_FOUND: 'We could not find this room.',
  RATE_PLAN_NOT_FOUND: 'This rate is no longer offered.',
  HOLD_NOT_FOUND: 'We could not find your room hold. Please start your booking again.',
  BOOKING_NOT_FOUND: 'We could not find that booking.',
  PROFILE_NOT_FOUND: 'We could not find that guest profile.',
  RATE_NOT_AVAILABLE: 'Some of your nights have no rate yet. Please try different dates.',
  INVENTORY_UNAVAILABLE: 'Sorry, this room is no longer available for your dates.',
  INVENTORY_BELOW_ALLOCATED:
    'The room count cannot be lower than the rooms already held or booked for that night.',
  HOLD_EXPIRED: 'Your hold on this room has expired. Please check availability again.',
  HOLD_NOT_ACTIVE: 'This room hold has already been used or released.',
  BOOKING_STATE_INVALID: 'This booking cannot be changed in its current state.',
  CANCELLATION_NOT_ALLOWED: 'This booking can no longer be cancelled.',
  PAYMENT_IN_PROGRESS:
    'Your payment is still being processed. Please wait a moment and check again.',
  PAYMENT_ATTEMPTS_EXHAUSTED:
    'Too many payment attempts did not go through, so the room was released. Please start a new booking.',
  PRICE_CHANGED:
    'The price of your stay changed after you chose your room. Please check availability again to see the new price.',
  CONFLICT: 'This was changed at the same moment by someone else. Please refresh and try again.',
  PAYMENT_DECLINED: 'Your payment was declined. Please try another card or payment method.',
  PAYMENT_TIMEOUT:
    'The payment provider did not answer in time. Please check again in a moment; you will not be charged twice.',
  PAYMENT_ERROR:
    'Your payment could not be processed. Please try again or use another payment method.',
  HOLD_LIMIT_REACHED:
    'There are already several rooms on hold from your connection. Please finish or release one of those bookings, or wait a few minutes for them to expire.',
  UNSUPPORTED_MEDIA_TYPE:
    'The request was sent in a format we cannot read. Please reload the page and try again.',
  ADMIN_ACCESS_DENIED: 'You do not have access to this page.',
  INTERNAL: 'Something went wrong on our side. Please try again in a moment.',
};

export const declines: Record<DeclineCode, string> = {
  insufficient_funds:
    'The payment was declined because there are not enough funds. Please try another card or payment method.',
  card_declined: 'Your card was declined. Please try another card or payment method.',
  expired_card: 'This card has expired. Please use another card.',
  incorrect_cvc: 'The security code (CVC) is not correct. Please check it and try again.',
  authentication_required:
    'Your bank needs you to confirm this payment. Please try again and complete the verification step.',
  fraud_suspected:
    'The payment was declined for security reasons. Please contact your card issuer or use another payment method.',
  limit_exceeded:
    'This payment is over your card or wallet limit. Please try another payment method.',
  wallet_cancelled:
    'The payment was cancelled in your wallet app. You can try again whenever you are ready.',
  other: 'The payment was declined. Please try another payment method.',
};

export const policy: PolicyCopy = {
  free: 'Free cancellation until {until}.',
  charge: 'Until {until}, cancelling costs {percent} of the total price.',
  between: 'After {from} and until {until}, cancelling costs {percent} of the total price.',
  after: 'After {from}, cancelling or not showing up costs 100% of the total price.',
  always: 'Cancelling at any time, or not showing up, costs 100% of the total price.',
  nonRefundable:
    'This rate is non-refundable: cancelling at any time, or not showing up, costs 100% of the total price.',
  footer: 'All times are local time at the property ({zone}). Check-in is {checkIn}.',
};
