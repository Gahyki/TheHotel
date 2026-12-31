import type { VerifiedAdmin } from '../admin/types.ts';
import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import type {
  BookingCancellationCode,
  BookingStatus,
  CancellationActor,
  CurrencyCode,
  Locale,
  Money,
  Occupancy,
  PolicySnapshot,
  Stay,
} from '../core/types.ts';
import type {
  DeclineCode,
  PaymentAction,
  PaymentMethod,
  PaymentOperation,
  PaymentPort,
  PaymentResult,
  ProviderReturn,
} from '../payments/port.ts';
import type { PriceQuote } from '../pricing/types.ts';
import type { GuestInput } from '../profiles/types.ts';

export interface PaymentDeps extends HotelDeps {
  payments: PaymentPort;
}

export interface PaymentInput {
  /** One of settings.paymentMethods (else VALIDATION_FAILED at payment.method). */
  method: PaymentMethod;
  /**
   * Kept on the attempt: each resend of its key carries it; the same token again is a replay. At
   * most 2,048 characters, none Postgres refuses (VALIDATION_FAILED at payment.token).
   */
  token?: string | null;
}

export interface PlaceBookingInput {
  holdId: string;
  guest: GuestInput;
  payment: PaymentInput;
  /** The guest accepted the terms and the shown cancellation policy. Must be true. */
  acceptTerms: boolean;
  clientIp?: string | null;
}

export interface RetryPaymentInput {
  bookingId: string;
  /**
   * Starts a new attempt after a decline, unless its token is the one the declined attempt was sent
   * with (a resent request). Ignored otherwise: an open or unsettled attempt is resent with its own
   * key, method, amount and token. Without it a declined booking answers its decline.
   */
  payment?: PaymentInput;
  /**
   * The provider's return query when the guest comes back from a redirect flow: at most 20 string
   * pairs, names up to 64 and values up to 2,048 characters (else VALIDATION_FAILED); an empty one
   * is no return. Stored on the open attempt (so the resolver can use it too) unless one is already,
   * and passed to retrieve; it replaces a stored one only when retrieve with that one still answers
   * action_required.
   */
  providerReturn?: ProviderReturn | null;
  clientIp?: string | null;
}

/** Null fields after the guest's profile was erased. */
export interface BookingGuest {
  givenName: string | null;
  familyName: string | null;
  givenNameLatin: string | null;
  familyNameLatin: string | null;
  email: string | null;
  phoneE164: string | null;
}

/** 'pending' and 'requires_action' are open; 'timed_out' and a retryable 'failed' are unsettled. */
export type PaymentAttemptStatus =
  'pending' | 'requires_action' | 'succeeded' | 'declined' | 'timed_out' | 'failed';

export interface PaymentAttemptView {
  operation: 'authorize' | 'capture' | 'cancel_authorization' | 'refund';
  attemptNo: number;
  method: PaymentMethod;
  status: PaymentAttemptStatus;
  amount: Money;
  currency: CurrencyCode;
  declineCode: string | null;
  errorCode: string | null;
  /** Only on a failed attempt: true while the same request may still succeed (unsettled). */
  retryable: boolean;
  action: PaymentAction | null;
  /**
   * When the request was last sent, or when the resolver last moved the attempt to the back of its
   * queue (its settling threw, or a lookup decided nothing and nothing was sent).
   */
  requestedAt: Date;
  completedAt: Date | null;
}

export interface BookingPaymentSummary {
  method: PaymentMethod;
  paidAmount: Money;
  refundedAmount: Money;
  declines: number;
  attempts: PaymentAttemptView[];
}

/** Full view with the guest's contact details: admin and server-side use only, never a public route. */
export interface BookingView {
  id: string;
  reference: string;
  status: BookingStatus;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  holdId: string;
  guestProfileId: string;
  stay: Stay;
  nights: number;
  occupancy: Occupancy;
  locale: Locale;
  guest: BookingGuest;
  specialRequests: string | null;
  /** ISO 4217: every amount of the booking (quote, payment, cancellation) is in its minor unit. */
  currency: CurrencyCode;
  quote: PriceQuote;
  /** locale: the language text is written in (i18n.policyLocale of the guest's locale). */
  policy: { text: string; locale: Locale; snapshot: PolicySnapshot };
  checkInAt: Date;
  holdExpiresAt: Date | null;
  payment: BookingPaymentSummary;
  cancellation: {
    by: CancellationActor;
    code: BookingCancellationCode;
    /** Staff's note, when one was given. */
    reason: string | null;
    fee: Money | null;
    at: Date;
  } | null;
  createdAt: Date;
  confirmedAt: Date | null;
  checkedInAt: Date | null;
  checkedOutAt: Date | null;
  noShowAt: Date | null;
}

/**
 * What a public route may return: no email, phone, special requests, profile id, payment attempt
 * details or staff's cancellation note. Build it with toPublicBookingView.
 */
export type PublicBookingView = Omit<
  BookingView,
  'guest' | 'guestProfileId' | 'specialRequests' | 'payment' | 'cancellation'
> & {
  guest: Pick<BookingGuest, 'givenName' | 'familyName' | 'givenNameLatin' | 'familyNameLatin'>;
  payment: Pick<BookingPaymentSummary, 'method' | 'paidAmount' | 'refundedAmount' | 'declines'>;
  cancellation: Omit<NonNullable<BookingView['cancellation']>, 'reason'> | null;
};

/**
 * Public routes return PlaceBookingResult<PublicBookingView>. Idempotent: asking again about a
 * booking whose payment is settled, or declined, answers from its state, so a lost response is
 * safe to retry. The open answers carry the hold's expiry and payBefore, the last moment the guest
 * is sure to finish paying: end a countdown at payBefore.
 */
export type PlaceBookingResult<TBooking = BookingView> =
  /** Also for bookings already past confirmation (checked_in, checked_out, no_show). */
  | { outcome: 'confirmed'; booking: TBooking }
  /** The guest must finish at the provider; the booking stays pending and the hold is kept. */
  | {
      outcome: 'action_required';
      booking: TBooking;
      action: PaymentAction;
      holdExpiresAt: Date;
      /** holdExpiresAt: after it the resolver abandons the session. */
      payBefore: Date;
    }
  /**
   * Hold kept until payBefore; another attempt, any method, may follow: retryPayment with a
   * payment whose token is new.
   */
  | {
      outcome: 'declined';
      booking: TBooking;
      declineCode: DeclineCode;
      attemptsLeft: number;
      /** As payBefore: a decline ends the hold there; its rooms are on sale from then. */
      holdExpiresAt: Date;
      /**
       * The last moment a retry is sure to reach the provider: the hold's expiry, never later than
       * paymentAttemptStaleSeconds before the booking's paymentDeadline. After it, a retry that has
       * to send a payment may find the rooms gone or the deadline too near for the call, and then
       * cancels the booking (hold_expired).
       */
      payBefore: Date;
    }
  /** Unsettled (timeout or retryable provider error): retryPayment resends the same idempotency key. */
  | {
      outcome: 'pending';
      booking: TBooking;
      reason: 'timeout' | 'provider_error';
      /** Never past the paymentDeadline; may outlast payBefore, for a resend's call in flight. */
      holdExpiresAt: Date;
      /**
       * The last moment a retry is sure to reach the provider: holdExpiresAt, or
       * paymentAttemptStaleSeconds before the booking's paymentDeadline when that is sooner. After
       * it, a retry that has to send the payment again may find the rooms gone or the deadline too
       * near for the call, and then cancels the booking (hold_expired).
       */
      payBefore: Date;
    }
  /** Terminal: the booking is cancelled and its rooms released; reason is its cancellation code. */
  | {
      outcome: 'failed';
      booking: TBooking;
      reason: BookingCancellationCode;
    };

/** Staff cancellation (actor 'admin', code staff_cancelled). Guest self-service waits for authentication. */
export interface CancelBookingInput {
  bookingId: string;
  admin: VerifiedAdmin;
  /** Staff's note: at most 1,000 characters Postgres stores (else VALIDATION_FAILED at reason). */
  reason?: string | null;
}

export interface CancelBookingResult {
  booking: BookingView;
  evaluation: CancellationEvaluation;
  /**
   * The port's answer to the refund (or cancel_authorization) sent after the cancellation committed;
   * null when nothing was owed back. A timeout or retryable error (adapter_rejected when the call
   * rejected) is settled by resolvePendingPayments.
   */
  refund: PaymentResult | null;
}

export interface ResolveOptions {
  limit?: number;
  /** Settle only this booking (e.g. from the consumer's after-response hook). */
  bookingId?: string;
  /**
   * Called for each attempt whose settling threw, and the run goes on. For an adapter that rejected,
   * the error is its rejection and the attempt the one that call was for (e.g. the capture a late
   * success sent).
   */
  onError?: (
    error: unknown,
    attempt: { bookingId: string; operation: PaymentOperation; attemptNo: number },
  ) => void;
}

export interface ResolveResult {
  settled: number;
  confirmed: number;
  cancelled: number;
  captured: number;
  refunded: number;
  /** Attempts whose settling threw; a later run tries them again, after the others. */
  failed: number;
}
