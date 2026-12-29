import type { Clock } from '../core/clock.ts';
import { systemClock } from '../core/clock.ts';
import type {
  AuthorizeRequest,
  PaymentOperation,
  PaymentPort,
  PaymentResult,
} from '../payments/port.ts';

export type FakeOutcome = 'success' | 'declined' | 'timeout' | 'error' | 'retryable_error';

export interface FakePaymentPort extends PaymentPort {
  /** Every call in order. */
  readonly calls: Array<{ operation: PaymentOperation | 'retrieve'; idempotencyKey: string }>;
  /** Outcomes for the next new keys of an operation, used in order; afterwards 'success'. */
  queue(operation: PaymentOperation, ...outcomes: FakeOutcome[]): void;
  /** Successful operations per key: never more than one per key. */
  applied(operation: PaymentOperation): string[];
}

/**
 * A provider stand-in that honours idempotency: a key it has settled returns the same result again.
 * With `timeoutsApplied`, a timed-out request was really processed (retrieve then reports success),
 * which is the case that must not lead to a second charge.
 */
export function createFakePaymentPort(
  options: { clock?: Clock; timeoutsApplied?: boolean } = {},
): FakePaymentPort {
  const clock = options.clock ?? systemClock;
  const queues = new Map<PaymentOperation, FakeOutcome[]>();
  const ledger = new Map<string, PaymentResult>();
  const calls: FakePaymentPort['calls'] = [];
  let sequence = 0;

  function settle(
    operation: PaymentOperation,
    key: string,
    amountYen: number,
    method: AuthorizeRequest['method'],
  ): PaymentResult {
    const known = ledger.get(key);
    if (known) return known;
    const outcome = queues.get(operation)?.shift() ?? 'success';
    const status = {
      authorize: 'authorized',
      capture: 'captured',
      cancel_authorization: 'cancelled',
      refund: 'refunded',
    } as const;
    const success: PaymentResult = {
      outcome: 'success',
      operation,
      status: status[operation],
      providerReference: `fake_${++sequence}`,
      amountYen,
      currency: 'JPY',
      method,
      processedAt: clock.now(),
      providerResponse: { fake: true },
    };
    switch (outcome) {
      case 'success':
        ledger.set(key, success);
        return success;
      case 'declined': {
        const declined: PaymentResult = {
          outcome: 'declined',
          operation,
          declineCode: 'card_declined',
          message: 'The card was declined.',
          providerReference: `fake_${++sequence}`,
          providerResponse: { fake: true },
        };
        ledger.set(key, declined);
        return declined;
      }
      case 'timeout':
        if (options.timeoutsApplied) ledger.set(key, success);
        return { outcome: 'timeout', operation, elapsedMs: 30_000 };
      case 'error':
      case 'retryable_error': {
        const retryable = outcome === 'retryable_error';
        const failed: PaymentResult = {
          outcome: 'error',
          operation,
          errorCode: retryable ? 'provider_unavailable' : 'invalid_request',
          message: retryable ? 'Provider unavailable.' : 'Invalid request.',
          retryable,
          providerResponse: { fake: true },
        };
        if (!retryable) ledger.set(key, failed);
        return failed;
      }
    }
  }

  const methodByReference = new Map<string, AuthorizeRequest['method']>();
  const methodOf = (reference: string) => methodByReference.get(reference) ?? 'card';

  return {
    calls,
    queue(operation, ...outcomes) {
      queues.set(operation, [...(queues.get(operation) ?? []), ...outcomes]);
    },
    applied(operation) {
      return [...ledger.entries()]
        .filter(([, result]) => result.outcome === 'success' && result.operation === operation)
        .map(([key]) => key);
    },
    async authorize(request) {
      calls.push({ operation: 'authorize', idempotencyKey: request.idempotencyKey });
      const result = settle('authorize', request.idempotencyKey, request.amountYen, request.method);
      if (result.outcome === 'success')
        methodByReference.set(result.providerReference, request.method);
      return result;
    },
    async capture(request) {
      calls.push({ operation: 'capture', idempotencyKey: request.idempotencyKey });
      return settle(
        'capture',
        request.idempotencyKey,
        request.amountYen,
        methodOf(request.providerReference),
      );
    },
    async cancelAuthorization(request) {
      calls.push({ operation: 'cancel_authorization', idempotencyKey: request.idempotencyKey });
      return settle(
        'cancel_authorization',
        request.idempotencyKey,
        0,
        methodOf(request.providerReference),
      );
    },
    async refund(request) {
      calls.push({ operation: 'refund', idempotencyKey: request.idempotencyKey });
      return settle(
        'refund',
        request.idempotencyKey,
        request.amountYen,
        methodOf(request.providerReference),
      );
    },
    async retrieve(request) {
      calls.push({ operation: 'retrieve', idempotencyKey: request.idempotencyKey });
      return ledger.get(request.idempotencyKey) ?? null;
    },
  };
}
