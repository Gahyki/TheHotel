import { expect, it } from 'vitest';
import { resolveSettings } from './settings.ts';

it('refuses a stale time longer than the payment grace', () => {
  expect(() => resolveSettings({ paymentAttemptStaleSeconds: 301 })).toThrow(/paymentGraceSeconds/);
  expect(() =>
    resolveSettings({ paymentAttemptStaleSeconds: 900, paymentGraceSeconds: 60 }),
  ).toThrow(/paymentGraceSeconds/);
  expect(resolveSettings({ paymentAttemptStaleSeconds: 300 }).paymentGraceSeconds).toBe(300);
});
