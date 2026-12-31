import type { CurrencyCode, Money } from '../core/types.ts';

/**
 * A payment method id the site registered in settings.paymentMethods (its adapters' names, e.g.
 * 'card' or 'bank_redirect'). The library stores it with the booking and each attempt and passes
 * it to the port; what it means is the adapter's business.
 */
export type PaymentMethod = string;
/** Characters a payment token may have; it is stored with its attempt. */
export const PAYMENT_TOKEN_MAX_LENGTH = 2_048;

export type PaymentOperation = 'authorize' | 'capture' | 'cancel_authorization' | 'refund';

export interface PaymentCustomer {
  email: string;
  /**
   * Given name first, each part in Latin script where the guest gave one, else as typed; no family
   * name for a guest with one name. Empty once the guest was erased.
   */
  name: string;
  phoneE164: string | null;
  /**
   * The IP of the request that made this call (the consumer's client IP header), null when it set
   * none or the background resolver sends it. It may differ between sends of one key: keep it out of
   * what the provider compares for idempotency.
   */
  ip: string | null;
}

interface BaseRequest {
  /**
   * The same key always means the same operation: a provider that sees a key again must
   * return the original result and never move money twice. Every send of a key carries the same
   * fields as the first (amount, currency, method, token, reference, description, customer name,
   * email and phone, metadata), except customer.ip.
   */
  idempotencyKey: string;
  /** In minor units of currency (minorUnitDigits): 12345 is $123.45 in USD, ¥12,345 in JPY. */
  amount: Money;
  /** ISO 4217: the booking's currency. One currency per booking; nothing is converted. */
  currency: CurrencyCode;
}

export interface AuthorizeRequest extends BaseRequest {
  method: PaymentMethod;
  /**
   * Opaque token from the provider's client SDK (card) or wallet session, stored with the attempt
   * so a resend of its key carries it too; mocks may ignore it.
   */
  paymentToken: string | null;
  bookingReference: string;
  description: string;
  customer: PaymentCustomer;
  /** Always has bookingId and attemptNo, so an adapter can build a return URL for redirect flows. */
  metadata: Readonly<Record<string, string>>;
}

export interface CaptureRequest extends BaseRequest {
  /** The method of the attempt (its booking's), so the request reaches that method's adapter. */
  method: PaymentMethod;
  providerReference: string;
}

export interface CancelAuthorizationRequest {
  idempotencyKey: string;
  method: PaymentMethod;
  providerReference: string;
}

export interface RefundRequest extends BaseRequest {
  method: PaymentMethod;
  providerReference: string;
  reason: 'guest_cancellation' | 'admin_cancellation' | 'inventory_lost' | 'other';
}

/**
 * The query string the provider sent the guest back with, as name/value pairs (e.g. a wallet's
 * approval token).
 */
export type ProviderReturn = Readonly<Record<string, string>>;

export interface RetrieveRequest {
  idempotencyKey: string;
  operation: PaymentOperation;
  /**
   * The last reference known for the attempt: for an authorize, what the provider last answered
   * (null if it never answered); for capture, cancel_authorization and refund, the payment they act
   * on until the provider answers with its own.
   */
  providerReference: string | null;
  method: PaymentMethod;
  amount: Money;
  currency: CurrencyCode;
  /**
   * Authorize only: the provider's return parameters, once the guest came back. A redirect flow that
   * needs an approval call (a wallet that approves with its session id and a return token) makes it
   * here, idempotently.
   * The library stores them on the attempt, so the background resolver passes them too.
   */
  providerReturn: ProviderReturn | null;
}

export const DECLINE_CODES = [
  'insufficient_funds',
  'card_declined',
  'expired_card',
  'incorrect_cvc',
  'authentication_required',
  'fraud_suspected',
  'limit_exceeded',
  'wallet_cancelled',
  'other',
] as const;
export type DeclineCode = (typeof DECLINE_CODES)[number];

export interface PaymentSucceeded {
  outcome: 'success';
  operation: PaymentOperation;
  /**
   * An authorize normally reports 'authorized'. A wallet that cannot reserve funds charges at once and
   * reports 'captured': the booking is then paid, capture is skipped, and undoing it is a refund.
   */
  status: 'authorized' | 'captured' | 'cancelled' | 'refunded';
  /** The provider's id for the payment (e.g. a payment intent or trade number). */
  providerReference: string;
  /**
   * What the provider took, as the request had it. For an authorize, another amount or currency
   * (an adapter's unit bug, a partial approval) is never kept: the booking is cancelled
   * (provider_error) and the payment undone. A capture or refund success for another amount or
   * currency is kept and flagged amount_mismatch: paidAmount or refundedAmount moves by the amount
   * reported when that is money in the booking's currency (a refund never past what was paid), else
   * by the attempt's. A cancel_authorization success's amount and currency are not read (its
   * request carries none).
   */
  amount: Money;
  currency: CurrencyCode;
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

/** What the guest must do at the provider to finish an authorize (wallets, 3-D Secure). */
export type PaymentAction = { type: 'redirect'; url: string } | { type: 'qr'; data: string };

/**
 * Authorize only: the guest must finish the payment at the provider. The attempt stays open; the
 * outcome is learned later with retrieve() (the guest's return, or the background resolver).
 */
export interface PaymentActionRequired {
  outcome: 'action_required';
  operation: 'authorize';
  action: PaymentAction;
  providerReference: string;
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
  /**
   * False only when the provider has certainly not done the operation and never will for this key
   * (for example it refused the request as invalid): the library then ends the attempt, and for an
   * authorize cancels the booking. When the outcome is unknown (an outage, the adapter's own
   * credentials refused, an answer it cannot read), answer true or 'timeout', so the attempt stays
   * unsettled and is asked about again, never ended while money may have moved.
   */
  retryable: boolean;
  providerResponse: Readonly<Record<string, unknown>>;
}

export type PaymentResult =
  PaymentSucceeded | PaymentActionRequired | PaymentDeclined | PaymentTimedOut | PaymentFailed;

/**
 * Implemented by the consumer, one adapter per payment method it registers.
 * Methods resolve with a result; they reject only on programming errors. The resolver counts and
 * reports those and goes on with the other attempts; in a guest or staff request a rejection counts
 * as a retryable error (adapter_rejected).
 */
export interface PaymentPort {
  /**
   * Reserve the amount. Wallet adapters that cannot reserve may charge here and report status
   * 'captured'; redirect and QR flows answer 'action_required'. Must give up (outcome 'timeout')
   * well before settings.paymentAttemptStaleSeconds.
   */
  authorize(request: AuthorizeRequest): Promise<PaymentResult>;
  capture(request: CaptureRequest): Promise<PaymentResult>;
  cancelAuthorization(request: CancelAuthorizationRequest): Promise<PaymentResult>;
  refund(request: RefundRequest): Promise<PaymentResult>;
  /**
   * The provider's record for a key: 'success', 'declined', 'action_required' while the guest has
   * not finished, or null when it never saw the key. A payment the provider recorded as failed for
   * good (it will never succeed for that key) is 'declined' too, with declineCode 'other' when no
   * other fits. Used to settle timeouts and open actions. With providerReturn it also finishes an
   * action the guest completed (the approval call), never moving money twice. When the lookup
   * itself fails, answer 'timeout' or 'error'. The library never takes either as the record: it
   * sends the same key again instead (once the booking has ended it only asks again, and staff see
   * paymentAttention), and an open action waits for its hold to end, then is cancelled.
   */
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
