import { describe, expect, it } from 'vitest';
import type { PaymentMethod } from '../payments/port.ts';
import { parseCancelReason, parsePayment, parseProviderReturn } from './inputs.ts';

function issuesOf(run: () => unknown): unknown {
  try {
    run();
    return 'accepted';
  } catch (error) {
    return (error as { code: string; details: unknown }).code === 'VALIDATION_FAILED'
      ? (error as { details: unknown }).details
      : error;
  }
}

describe('parsePayment', () => {
  it('takes a known method and a token of up to 2,048 characters Postgres stores', () => {
    expect(parsePayment({ method: 'alipay' })).toEqual({ method: 'alipay', token: null });
    expect(parsePayment({ method: 'card', token: '😀'.repeat(2048) })).toEqual({
      method: 'card',
      token: '😀'.repeat(2048),
    });
    for (const token of ['😀'.repeat(2049), 'tok\u0000x', 'tok\ud83dx', 7 as unknown as string]) {
      expect(issuesOf(() => parsePayment({ method: 'card', token }))).toEqual({
        issues: [{ path: 'payment.token', code: 'VALIDATION_FAILED' }],
      });
    }
    expect(
      issuesOf(() => parsePayment({ method: 'paypal' as PaymentMethod, token: 'x\u0000' })),
    ).toEqual({
      issues: [
        { path: 'payment.method', code: 'VALIDATION_FAILED' },
        { path: 'payment.token', code: 'VALIDATION_FAILED' },
      ],
    });
    expect(issuesOf(() => parsePayment(undefined))).toEqual({
      issues: [{ path: 'payment.method', code: 'VALIDATION_FAILED' }],
    });
  });
});

describe('parseProviderReturn', () => {
  const refused = { issues: [{ path: 'providerReturn', code: 'VALIDATION_FAILED' }] };

  it('takes up to 20 pairs, counting characters rather than UTF-16 units, and null', () => {
    const twenty = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [
        `${'n'.repeat(62)}${String(i).padStart(2, '0')}`,
        'v'.repeat(2048),
      ]),
    );
    expect(parseProviderReturn(twenty)).toEqual(twenty);
    const wide = { ['名'.repeat(64)]: '𠀋'.repeat(2048), '': '' };
    expect(parseProviderReturn(wide)).toEqual(wide);
    expect(parseProviderReturn(null)).toBeNull();
    expect(parseProviderReturn(undefined)).toBeNull();
  });

  it('refuses text jsonb cannot store, the limits and anything but string pairs', () => {
    const entries = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, 'v']));
    for (const value of [
      { pg_token: 'a\u0000b' },
      { 'pg\u0000token': 'abc' },
      { pg_token: 'a\ud800b' },
      { '\udc00': 'abc' },
      entries(21),
      { ['n'.repeat(65)]: 'v' },
      { pg_token: '𠀋'.repeat(2049) },
      { pg_token: 'v'.repeat(2049) },
      { pg_token: 123 },
      { nested: { a: 'b' } },
      ['pg_token', 'abc'],
      'pg_token=abc',
    ]) {
      expect(issuesOf(() => parseProviderReturn(value))).toEqual(refused);
    }
  });
});

describe('parseCancelReason', () => {
  it('takes a note of up to 1,000 characters Postgres stores, or none', () => {
    expect(parseCancelReason('😀'.repeat(1000))).toBe('😀'.repeat(1000));
    expect(parseCancelReason(null)).toBeNull();
    expect(parseCancelReason(undefined)).toBeNull();
    for (const reason of ['😀'.repeat(1001), 'Guest\u0000called', 'Guest \ud83d called', 7]) {
      expect(issuesOf(() => parseCancelReason(reason))).toEqual({
        issues: [{ path: 'reason', code: 'VALIDATION_FAILED' }],
      });
    }
  });
});
