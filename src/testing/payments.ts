import type { Clock } from '../core/clock.ts';
import { systemClock } from '../core/clock.ts';
import type {
  PaymentDeclined,
  PaymentMethod,
  PaymentOperation,
  PaymentPort,
  PaymentResult,
  PaymentSucceeded,
  RetrieveRequest,
} from '../payments/port.ts';

export type FakeOutcome =
  'success' | 'declined' | 'timeout' | 'error' | 'retryable_error' | 'action_required';

export interface FakePaymentPort extends PaymentPort {
  /** Every call in order; a retrieve call keeps its whole request. */
  readonly calls: Array<
    | { operation: PaymentOperation; idempotencyKey: string }
    | ({ operation: 'retrieve' } & { idempotencyKey: string; request: RetrieveRequest })
  >;
  /** Outcomes for the next new keys of an operation, used in order; afterwards 'success'. */
  queue(operation: PaymentOperation, ...outcomes: FakeOutcome[]): void;
  /** Successful operations per key: never more than one per key. */
  applied(operation: PaymentOperation): string[];
  /** The guest finished (or abandoned) an authorize that answered 'action_required'. */
  completeAction(idempotencyKey: string, outcome: 'success' | 'declined'): void;
  /**
   * Holds every later call of `operation` in flight until the returned function runs. Meanwhile a
   * second call with a key already in flight gets a retryable 'idempotency_key_in_use' error, as
   * real providers answer.
   */
  pause(operation: PaymentOperation): () => void;
}

/**
 * A provider stand-in that honours idempotency: a key it has settled returns the same result again.
 * With `timeoutsApplied`, a timed-out request was really processed (retrieve then reports success),
 * which is the case that must not lead to a second charge. With `authorizeCaptures`, a successful
 * authorize charges at once (status 'captured'), like a wallet that cannot reserve funds.
 */
export function createFakePaymentPort(
  options: { clock?: Clock; timeoutsApplied?: boolean; authorizeCaptures?: boolean } = {},
): FakePaymentPort {
  const clock = options.clock ?? systemClock;
  const queues = new Map<PaymentOperation, FakeOutcome[]>();
  const ledger = new Map<string, PaymentResult>();
  const amounts = new Map<string, { amountYen: number; method: PaymentMethod }>();
  const calls: FakePaymentPort['calls'] = [];
  const inFlight = new Set<string>();
  const gates = new Map<PaymentOperation, Promise<void>>();
  const methodByReference = new Map<string, PaymentMethod>();
  let sequence = 0;

  const successStatus = {
    authorize: options.authorizeCaptures ? 'captured' : 'authorized',
    capture: 'captured',
    cancel_authorization: 'cancelled',
    refund: 'refunded',
  } as const;

  function succeeded(
    operation: PaymentOperation,
    amountYen: number,
    method: PaymentMethod,
    providerReference = `fake_${++sequence}`,
  ): PaymentSucceeded {
    return {
      outcome: 'success',
      operation,
      status: successStatus[operation],
      providerReference,
      amountYen,
      currency: 'JPY',
      method,
      processedAt: clock.now(),
      providerResponse: { fake: true },
    };
  }

  function declined(operation: PaymentOperation): PaymentDeclined {
    return {
      outcome: 'declined',
      operation,
      declineCode: operation === 'authorize' ? 'card_declined' : 'other',
      message: 'The payment was declined.',
      providerReference: `fake_${++sequence}`,
      providerResponse: { fake: true },
    };
  }

  function settle(
    operation: PaymentOperation,
    key: string,
    amountYen: number,
    method: PaymentMethod,
  ): PaymentResult {
    const known = ledger.get(key);
    if (known) return known;
    const outcome = queues.get(operation)?.shift() ?? 'success';
    switch (outcome) {
      case 'success': {
        const result = succeeded(operation, amountYen, method);
        ledger.set(key, result);
        return result;
      }
      case 'declined': {
        const result = declined(operation);
        ledger.set(key, result);
        return result;
      }
      case 'action_required': {
        if (operation !== 'authorize') throw new Error('action_required is for authorize only');
        const providerReference = `fake_${++sequence}`;
        const result: PaymentResult = {
          outcome: 'action_required',
          operation,
          action: { type: 'redirect', url: `https://pay.example.test/${providerReference}` },
          providerReference,
          providerResponse: { fake: true },
        };
        ledger.set(key, result);
        amounts.set(key, { amountYen, method });
        return result;
      }
      case 'timeout':
        if (options.timeoutsApplied) ledger.set(key, succeeded(operation, amountYen, method));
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

  async function call(
    operation: PaymentOperation,
    key: string,
    amountYen: number,
    method: PaymentMethod,
  ): Promise<PaymentResult> {
    calls.push({ operation, idempotencyKey: key });
    if (inFlight.has(key)) {
      return {
        outcome: 'error',
        operation,
        errorCode: 'idempotency_key_in_use',
        message: 'A request with this key is still being processed.',
        retryable: true,
        providerResponse: { fake: true },
      };
    }
    inFlight.add(key);
    try {
      await gates.get(operation);
      const result = settle(operation, key, amountYen, method);
      if (result.outcome === 'success' || result.outcome === 'action_required') {
        methodByReference.set(result.providerReference, method);
      }
      return result;
    } finally {
      inFlight.delete(key);
    }
  }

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
    completeAction(key, outcome) {
      const open = ledger.get(key);
      const amount = amounts.get(key);
      if (open?.outcome !== 'action_required' || !amount) {
        throw new Error(`no open action for ${key}`);
      }
      ledger.set(
        key,
        outcome === 'success'
          ? succeeded('authorize', amount.amountYen, amount.method, open.providerReference)
          : { ...declined('authorize'), declineCode: 'wallet_cancelled' },
      );
    },
    pause(operation) {
      let release = () => {};
      gates.set(
        operation,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => {
        gates.delete(operation);
        release();
      };
    },
    authorize: (request) =>
      call('authorize', request.idempotencyKey, request.amountYen, request.method),
    capture: (request) =>
      call(
        'capture',
        request.idempotencyKey,
        request.amountYen,
        methodOf(request.providerReference),
      ),
    cancelAuthorization: (request) =>
      call('cancel_authorization', request.idempotencyKey, 0, methodOf(request.providerReference)),
    refund: (request) =>
      call(
        'refund',
        request.idempotencyKey,
        request.amountYen,
        methodOf(request.providerReference),
      ),
    async retrieve(request) {
      calls.push({ operation: 'retrieve', idempotencyKey: request.idempotencyKey, request });
      return ledger.get(request.idempotencyKey) ?? null;
    },
  };
}
