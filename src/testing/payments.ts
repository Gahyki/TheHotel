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

/** What a call moves: an amount in minor units of currency, by a method. */
interface Charge {
  amount: number;
  currency: string;
  method: PaymentMethod;
}

export type FakeOutcome =
  'success' | 'declined' | 'timeout' | 'error' | 'retryable_error' | 'action_required';

export interface FakePaymentPort extends PaymentPort {
  /** Every call in order; a retrieve call keeps its whole request. */
  readonly calls: Array<
    | { operation: PaymentOperation; idempotencyKey: string }
    | ({ operation: 'retrieve' } & { idempotencyKey: string; request: RetrieveRequest })
  >;
  /**
   * Outcomes for the next calls of an operation whose key has no result yet, used in order;
   * afterwards 'success'. A timeout (without timeoutsApplied) and a retryable error record none, so
   * a resend of that key takes the next outcome too.
   */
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
  const amounts = new Map<string, Charge>();
  const calls: FakePaymentPort['calls'] = [];
  const inFlight = new Set<string>();
  const gates = new Map<PaymentOperation, Promise<void>>();
  const currencyByReference = new Map<string, string>();
  let sequence = 0;

  const successStatus = {
    authorize: options.authorizeCaptures ? 'captured' : 'authorized',
    capture: 'captured',
    cancel_authorization: 'cancelled',
    refund: 'refunded',
  } as const;

  function succeeded(
    operation: PaymentOperation,
    { amount, currency, method }: Charge,
    providerReference = `fake_${++sequence}`,
  ): PaymentSucceeded {
    return {
      outcome: 'success',
      operation,
      status: successStatus[operation],
      providerReference,
      amount,
      currency,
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

  function settle(operation: PaymentOperation, key: string, charge: Charge): PaymentResult {
    const known = ledger.get(key);
    if (known) return known;
    const outcome = queues.get(operation)?.shift() ?? 'success';
    switch (outcome) {
      case 'success': {
        const result = succeeded(operation, charge);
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
        amounts.set(key, charge);
        return result;
      }
      case 'timeout':
        if (options.timeoutsApplied) ledger.set(key, succeeded(operation, charge));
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
    charge: Charge,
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
      const result = settle(operation, key, charge);
      if (result.outcome === 'success' || result.outcome === 'action_required') {
        currencyByReference.set(result.providerReference, charge.currency);
      }
      return result;
    } finally {
      inFlight.delete(key);
    }
  }

  const paidWith = (
    reference: string,
    method: PaymentMethod,
    amount: number,
    currency?: string,
  ): Charge => ({
    amount,
    currency: currency ?? currencyByReference.get(reference) ?? 'USD',
    method,
  });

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
          ? succeeded('authorize', amount, open.providerReference)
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
    authorize: (request) => call('authorize', request.idempotencyKey, request),
    capture: (request) =>
      call(
        'capture',
        request.idempotencyKey,
        paidWith(request.providerReference, request.method, request.amount, request.currency),
      ),
    cancelAuthorization: (request) =>
      call(
        'cancel_authorization',
        request.idempotencyKey,
        paidWith(request.providerReference, request.method, 0),
      ),
    refund: (request) =>
      call(
        'refund',
        request.idempotencyKey,
        paidWith(request.providerReference, request.method, request.amount, request.currency),
      ),
    async retrieve(request) {
      calls.push({ operation: 'retrieve', idempotencyKey: request.idempotencyKey, request });
      return ledger.get(request.idempotencyKey) ?? null;
    },
  };
}
