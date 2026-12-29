import type { VerifiedAdmin } from '../admin/types.ts';
import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import type {
  BookingCancellationCode,
  BookingStatus,
  CancellationActor,
  Locale,
  Occupancy,
  PolicySnapshot,
  Stay,
  Yen,
} from '../core/types.ts';
import type {
  DeclineCode,
  PaymentAction,
  PaymentMethod,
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
  method: PaymentMethod;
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
  /** Ignored when the last attempt is unsettled: that attempt is resent unchanged with its key. */
  payment?: PaymentInput;
  /**
   * The provider's return query when the guest comes back from a redirect flow. Stored on the open
   * attempt (so the resolver can use it too) and passed to retrieve.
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
  amountYen: Yen;
  declineCode: string | null;
  errorCode: string | null;
  /** Only on a failed attempt: true while the same request may still succeed (unsettled). */
  retryable: boolean;
  action: PaymentAction | null;
  /** When the request was last sent. */
  requestedAt: Date;
  completedAt: Date | null;
}

export interface BookingPaymentSummary {
  method: PaymentMethod;
  paidYen: Yen;
  refundedYen: Yen;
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
  quote: PriceQuote;
  policy: { text: string; locale: Locale; snapshot: PolicySnapshot };
  checkInAt: Date;
  holdExpiresAt: Date | null;
  payment: BookingPaymentSummary;
  cancellation: {
    by: CancellationActor;
    code: BookingCancellationCode;
    /** Staff's note, when one was given. */
    reason: string | null;
    feeYen: Yen | null;
    at: Date;
  } | null;
  createdAt: Date;
  confirmedAt: Date | null;
  checkedInAt: Date | null;
  checkedOutAt: Date | null;
  noShowAt: Date | null;
}

/**
 * What a public route may return: no email, phone, special requests, profile id or payment attempt
 * details. Build it with toPublicBookingView.
 */
export type PublicBookingView = Omit<
  BookingView,
  'guest' | 'guestProfileId' | 'specialRequests' | 'payment'
> & {
  guest: Pick<BookingGuest, 'givenName' | 'familyName' | 'givenNameLatin' | 'familyNameLatin'>;
  payment: Pick<BookingPaymentSummary, 'method' | 'paidYen' | 'refundedYen' | 'declines'>;
};

/**
 * Public routes return PlaceBookingResult<PublicBookingView>. Idempotent: asking again about a
 * booking whose payment is settled answers from its state, so a lost response is safe to retry.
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
    }
  /** Hold kept until it expires (never extended past the payment grace); another attempt, any method, may follow. */
  | {
      outcome: 'declined';
      booking: TBooking;
      declineCode: DeclineCode;
      attemptsLeft: number;
      holdExpiresAt: Date;
    }
  /** Unsettled (timeout or retryable provider error): retryPayment resends the same idempotency key. */
  | {
      outcome: 'pending';
      booking: TBooking;
      reason: 'timeout' | 'provider_error';
      holdExpiresAt: Date;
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
  reason?: string | null;
}

export interface CancelBookingResult {
  booking: BookingView;
  evaluation: CancellationEvaluation;
  /**
   * The port's answer to the refund (or cancel_authorization) sent after the cancellation committed;
   * null when nothing was owed back. A timeout or retryable error is settled by resolvePendingPayments.
   */
  refund: PaymentResult | null;
}

export interface ResolveOptions {
  limit?: number;
  /** Settle only this booking (e.g. from the consumer's after-response hook). */
  bookingId?: string;
}

export interface ResolveResult {
  settled: number;
  confirmed: number;
  cancelled: number;
  captured: number;
  refunded: number;
}
