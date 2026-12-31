import { describe, expect, it } from 'vitest';
import {
  type AttemptRow,
  isOpen,
  isUnsettled,
  patchFor,
  retrieveRequestFor,
  sameProviderReturn,
  sortAttempts,
} from './attempts.ts';

const now = new Date('2028-02-25T01:00:00.000Z');
const response = { fake: true };

describe('attempt states', () => {
  it('calls pending and requires_action open, timed_out and retryable failures unsettled', () => {
    const states = [
      ['pending', false],
      ['requires_action', false],
      ['succeeded', false],
      ['declined', false],
      ['timed_out', false],
      ['failed', true],
      ['failed', false],
    ] as const;
    expect(states.map(([status]) => isOpen({ status }))).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(states.map(([status, retryable]) => isUnsettled({ status, retryable }))).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      false,
    ]);
  });

  it('orders attempts by operation, then number', () => {
    const attempts = [
      { operation: 'refund', attemptNo: 1 },
      { operation: 'authorize', attemptNo: 2 },
      { operation: 'capture', attemptNo: 1 },
      { operation: 'cancel_authorization', attemptNo: 1 },
      { operation: 'authorize', attemptNo: 1 },
    ] as const;
    expect(sortAttempts(attempts).map((a) => `${a.operation}:${a.attemptNo}`)).toEqual([
      'authorize:1',
      'authorize:2',
      'capture:1',
      'cancel_authorization:1',
      'refund:1',
    ]);
  });
});

describe('patchFor', () => {
  it('maps every provider answer to the attempt columns', () => {
    expect(
      patchFor(
        {
          outcome: 'success',
          operation: 'authorize',
          status: 'authorized',
          providerReference: 'pi_1',
          amount: 1000,
          currency: 'JPY',
          method: 'card',
          processedAt: now,
          providerResponse: response,
        },
        now,
      ),
    ).toEqual({
      status: 'succeeded',
      providerReference: 'pi_1',
      providerResponse: response,
      declineCode: null,
      errorCode: null,
      errorMessage: null,
      retryable: false,
      action: null,
      completedAt: now,
    });
    const action = { type: 'qr', data: 'weixin://pay' } as const;
    expect(
      patchFor(
        {
          outcome: 'action_required',
          operation: 'authorize',
          action,
          providerReference: 'wx_1',
          providerResponse: response,
        },
        now,
      ),
    ).toMatchObject({ status: 'requires_action', action, providerReference: 'wx_1' });
    expect(
      patchFor(
        {
          outcome: 'declined',
          operation: 'authorize',
          declineCode: 'insufficient_funds',
          message: 'No funds',
          providerReference: null,
          providerResponse: response,
        },
        now,
      ),
    ).toEqual({
      status: 'declined',
      declineCode: 'insufficient_funds',
      errorMessage: 'No funds',
      providerResponse: response,
      retryable: false,
      action: null,
      completedAt: now,
    });
    expect(patchFor({ outcome: 'timeout', operation: 'refund', elapsedMs: 1 }, now)).toEqual({
      status: 'timed_out',
      errorCode: 'timeout',
      errorMessage: null,
      retryable: false,
    });
    const error = {
      outcome: 'error',
      operation: 'capture',
      errorCode: 'busy',
      message: 'Busy',
      providerResponse: response,
    } as const;
    expect(patchFor({ ...error, retryable: true }, now)).toMatchObject({
      status: 'failed',
      retryable: true,
      completedAt: null,
    });
    expect(patchFor({ ...error, retryable: false }, now)).toMatchObject({
      status: 'failed',
      errorCode: 'busy',
      retryable: false,
      completedAt: now,
    });
  });
});

describe('retrieveRequestFor', () => {
  const attempt = {
    idempotencyKey: 'thehotel:b:authorize:1',
    operation: 'authorize',
    providerReference: 'tid_1',
    method: 'redirect_wallet',
    amount: 36_300,
    providerReturn: { return_token: 'p' },
  } as unknown as AttemptRow;

  it('passes the stored provider return for an authorize only', () => {
    expect(retrieveRequestFor(attempt)).toEqual({
      idempotencyKey: 'thehotel:b:authorize:1',
      operation: 'authorize',
      providerReference: 'tid_1',
      method: 'redirect_wallet',
      amount: 36_300,
      providerReturn: { return_token: 'p' },
    });
    expect(retrieveRequestFor({ ...attempt, operation: 'refund' }).providerReturn).toBeNull();
    expect(retrieveRequestFor({ ...attempt, providerReturn: null }).providerReturn).toBeNull();
  });
});

describe('sameProviderReturn', () => {
  it('compares the pairs, not their order', () => {
    const stored = JSON.parse('{"state":"ok","token":"t"}');
    expect(sameProviderReturn(stored, { token: 't', state: 'ok' })).toBe(true);
    expect(sameProviderReturn(stored, { token: 't' })).toBe(false);
    expect(sameProviderReturn(stored, { token: 't', state: 'ok', more: 'x' })).toBe(false);
    expect(sameProviderReturn(stored, { token: 't', status: 'ok' })).toBe(false);
    expect(sameProviderReturn(stored, { token: 't', state: 'no' })).toBe(false);
    expect(sameProviderReturn(null, null)).toBe(true);
    expect(sameProviderReturn(null, { token: 't' })).toBe(false);
    expect(sameProviderReturn(stored, null)).toBe(false);
    // A name only the prototype has is no pair.
    expect(sameProviderReturn({}, JSON.parse('{"__proto__":"x"}'))).toBe(false);
    expect(
      sameProviderReturn(JSON.parse('{"__proto__":"x"}'), JSON.parse('{"__proto__":"x"}')),
    ).toBe(true);
  });
});
