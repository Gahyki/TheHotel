import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import type {
  BookingStatus,
  CancellationActor,
  Locale,
  Occupancy,
  PolicySnapshot,
  Stay,
  Yen,
} from '../core/types.ts';
import type { PaymentMethod, PaymentPort, PaymentResult } from '../payments/port.ts';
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

export type PaymentAttemptStatus = 'pending' | 'succeeded' | 'declined' | 'timed_out' | 'failed';

export interface PaymentAttemptView {
  operation: 'authorize' | 'capture' | 'cancel_authorization' | 'refund';
  attemptNo: number;
  method: PaymentMethod;
  status: PaymentAttemptStatus;
  amountYen: Yen;
  declineCode: string | null;
  errorCode: string | null;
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

export type PlaceBookingResult =
  | { outcome: 'confirmed'; booking: BookingView }
  /** Hold kept until its original expiry; another attempt (any method) may follow. */
  | {
      outcome: 'declined';
      booking: BookingView;
      declineCode: string;
      attemptsLeft: number;
      holdExpiresAt: Date;
    }
  /** Unsettled (timeout or retryable provider error): retryPayment resends the same idempotency key. */
  | {
      outcome: 'pending';
      booking: BookingView;
      reason: 'timeout' | 'provider_error';
      holdExpiresAt: Date;
    }
  /** Terminal: the booking is cancelled and its rooms released. */
  | {
      outcome: 'failed';
      booking: BookingView;
      reason: 'attempts_exhausted' | 'hold_expired' | 'inventory_lost' | 'provider_error';
    };

export interface CancelBookingInput {
  bookingId: string;
  actor: CancellationActor;
  reason?: string | null;
}

export interface CancelBookingResult {
  booking: BookingView;
  evaluation: CancellationEvaluation;
  /** Null when nothing was paid or nothing is refundable. */
  refund: PaymentResult | null;
}

export interface ResolveResult {
  settled: number;
  confirmed: number;
  cancelled: number;
  captured: number;
}
