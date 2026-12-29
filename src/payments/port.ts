import type { Yen } from '../core/types.ts';

export const PAYMENT_METHODS = ['card', 'alipay', 'wechat_pay', 'kakao_pay'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PaymentOperation = 'authorize' | 'capture' | 'cancel_authorization' | 'refund';

export interface PaymentCustomer {
  email: string;
  name: string;
  phoneE164: string | null;
  /** Read from the consumer's configured client IP header, when it set one. */
  ip: string | null;
}

interface BaseRequest {
  /**
   * The same key always means the same operation: a provider that sees a key again must
   * return the original result and never move money twice.
   */
  idempotencyKey: string;
  amountYen: Yen;
  currency: 'JPY';
}

export interface AuthorizeRequest extends BaseRequest {
  method: PaymentMethod;
  /** Opaque token from the provider's client SDK (card) or wallet session; mocks may ignore it. */
  paymentToken: string | null;
  bookingReference: string;
  description: string;
  customer: PaymentCustomer;
  metadata: Readonly<Record<string, string>>;
}

export interface CaptureRequest extends BaseRequest {
  providerReference: string;
}

export interface CancelAuthorizationRequest {
  idempotencyKey: string;
  providerReference: string;
}

export interface RefundRequest extends BaseRequest {
  providerReference: string;
  reason: 'guest_cancellation' | 'admin_cancellation' | 'inventory_lost' | 'other';
}

export interface RetrieveRequest {
  idempotencyKey: string;
  operation: PaymentOperation;
}

export type DeclineCode =
  | 'insufficient_funds'
  | 'card_declined'
  | 'expired_card'
  | 'incorrect_cvc'
  | 'authentication_required'
  | 'fraud_suspected'
  | 'limit_exceeded'
  | 'wallet_cancelled'
  | 'other';

export interface PaymentSucceeded {
  outcome: 'success';
  operation: PaymentOperation;
  status: 'authorized' | 'captured' | 'cancelled' | 'refunded';
  /** The provider's id for the payment (e.g. a payment intent or trade number). */
  providerReference: string;
  amountYen: Yen;
  currency: 'JPY';
  method: PaymentMethod;
  processedAt: Date;
  providerResponse: Readonly<Record<string, unknown>>;
}

export interface PaymentDeclined {
  outcome: 'declined';
  operation: PaymentOperation;
  declineCode: DeclineCode;
  message: string;
  providerReference: string | null;
  providerResponse: Readonly<Record<string, unknown>>;
}

/** No answer in time: the operation may or may not have happened. Retry with the same idempotency key. */
export interface PaymentTimedOut {
  outcome: 'timeout';
  operation: PaymentOperation;
  elapsedMs: number;
}

export interface PaymentFailed {
  outcome: 'error';
  operation: PaymentOperation;
  errorCode: string;
  message: string;
  /** True when sending the same request again (same key) may succeed. */
  retryable: boolean;
  providerResponse: Readonly<Record<string, unknown>>;
}

export type PaymentResult = PaymentSucceeded | PaymentDeclined | PaymentTimedOut | PaymentFailed;

/**
 * Implemented by the consumer (card, Alipay, WeChat Pay, Kakao Pay adapters).
 * Methods resolve with a result; they reject only on programming errors.
 */
export interface PaymentPort {
  /** Reserve the amount. Wallet adapters that cannot reserve may charge here and report status 'captured'. */
  authorize(request: AuthorizeRequest): Promise<PaymentResult>;
  capture(request: CaptureRequest): Promise<PaymentResult>;
  cancelAuthorization(request: CancelAuthorizationRequest): Promise<PaymentResult>;
  refund(request: RefundRequest): Promise<PaymentResult>;
  /** The provider's record for a key, or null when it never saw it. Used to settle timeouts. */
  retrieve(request: RetrieveRequest): Promise<PaymentResult | null>;
}

/** Deterministic per booking, operation and attempt, so a retry of the same attempt reuses its key. */
export function paymentIdempotencyKey(
  bookingId: string,
  operation: PaymentOperation,
  attemptNo: number,
): string {
  return `thehotel:${bookingId}:${operation}:${attemptNo}`;
}
