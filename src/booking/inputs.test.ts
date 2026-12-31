import { describe, expect, it } from 'vitest';
import type { PaymentMethod } from '../payments/port.ts';
import { parsePayment as parse, parseCancelReason, parseProviderReturn } from './inputs.ts';

// The ids a site registered: anything else is refused.
const METHODS = ['card', 'qr_wallet'];
const parsePayment = (payment: Parameters<typeof parse>[0]) => parse(payment, METHODS);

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
  it('takes a registered method and a token of up to 2,048 characters Postgres stores', () => {
    expect(parsePayment({ method: 'qr_wallet' })).toEqual({ method: 'qr_wallet', token: null });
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
      issuesOf(() => parsePayment({ method: 'gift_card' as PaymentMethod, token: 'x\u0000' })),
    ).toEqual({
      issues: [
        { path: 'payment.method', code: 'VALIDATION_FAILED' },
        { path: 'payment.token', code: 'VALIDATION_FAILED' },
      ],
    });
    expect(issuesOf(() => parsePayment(undefined))).toEqual({
      issues: [{ path: 'payment.method', code: 'VALIDATION_FAILED' }],
    });
    // A method is the site's to register: the same id is refused where it is not registered.
    expect(issuesOf(() => parse({ method: 'gift_card' }, ['gift_card']))).toBe('accepted');
    expect(issuesOf(() => parse({ method: 'card' }, []))).toEqual({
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
      { return_token: 'a\u0000b' },
      { 'pg\u0000token': 'abc' },
      { return_token: 'a\ud800b' },
      { '\udc00': 'abc' },
      entries(21),
      { ['n'.repeat(65)]: 'v' },
      { return_token: '𠀋'.repeat(2049) },
      { return_token: 'v'.repeat(2049) },
      { return_token: 123 },
      { nested: { a: 'b' } },
      ['return_token', 'abc'],
      'return_token=abc',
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
