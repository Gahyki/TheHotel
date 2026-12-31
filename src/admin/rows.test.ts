import { describe, expect, it } from 'vitest';
import { needsPaymentAttention, staffGuestName } from './rows.ts';

describe('staffGuestName', () => {
  const name = (
    guestGivenName: string | null,
    guestFamilyName: string | null,
    guestGivenNameLatin: string | null,
    guestFamilyNameLatin: string | null,
  ) =>
    staffGuestName({ guestGivenName, guestFamilyName, guestGivenNameLatin, guestFamilyNameLatin });

  it('orders the name as the greeting does and adds the Latin form when it differs', () => {
    expect(name('美玲', '林', 'Meiling', 'Lin')).toBe('林 美玲 (Meiling Lin)');
    expect(name('민준', '김', 'Minjun', 'Kim')).toBe('김 민준 (Minjun Kim)');
    expect(name('はなこ', '山田', 'Hanako', 'Yamada')).toBe('山田 はなこ (Hanako Yamada)');
    expect(name('Emma', 'Wilson', 'Emma', 'Wilson')).toBe('Emma Wilson');
    expect(name('José', 'García', 'Jose', 'Garcia')).toBe('José García (Jose Garcia)');
    expect(name('Ｊｏｈｎ', 'Ｓｍｉｔｈ', 'John', 'Smith')).toBe(
      'Ｊｏｈｎ Ｓｍｉｔｈ (John Smith)',
    );
    expect(name('Иван', 'Иванов', 'Ivan', 'Ivanov')).toBe('Иван Иванов (Ivan Ivanov)');
  });

  it('falls back to the Latin form, and is null for an anonymized booking', () => {
    expect(name(null, null, 'Ivan', 'Ivanov')).toBe('Ivan Ivanov');
    expect(name('美玲', '林', null, null)).toBe('林 美玲');
    expect(name(null, null, null, null)).toBeNull();
  });
});

describe('needsPaymentAttention', () => {
  const row = (
    status: 'pending' | 'confirmed' | 'cancelled',
    money: { paidAmount?: number; refundedAmount?: number; cancellationFee?: number | null } = {},
  ) => ({
    status,
    total: 10_000,
    paidAmount: money.paidAmount ?? 10_000,
    refundedAmount: money.refundedAmount ?? 0,
    cancellationFee: money.cancellationFee ?? null,
  });
  type Status = 'pending' | 'succeeded' | 'failed' | 'declined' | 'timed_out';
  const attempt = (
    operation: 'authorize' | 'capture' | 'refund' | 'cancel_authorization',
    status: Status = 'pending',
  ) => ({ operation, status, retryable: false, errorCode: null as string | null });
  const authorize = attempt('authorize');
  const capture = attempt('capture');
  const refund = attempt('refund');

  it('flags money out of step only when nothing is left to settle it', () => {
    expect(needsPaymentAttention(row('confirmed'), [])).toBe(false);
    expect(needsPaymentAttention(row('confirmed', { paidAmount: 0 }), [])).toBe(true);
    expect(needsPaymentAttention(row('confirmed', { paidAmount: 0 }), [capture])).toBe(false);
    expect(needsPaymentAttention(row('cancelled'), [])).toBe(true);
    expect(needsPaymentAttention(row('cancelled'), [refund])).toBe(false);
    expect(needsPaymentAttention(row('cancelled', { refundedAmount: 10_000 }), [])).toBe(false);
    expect(needsPaymentAttention(row('cancelled', { cancellationFee: 10_000 }), [])).toBe(false);
    expect(needsPaymentAttention(row('cancelled', { paidAmount: 0 }), [])).toBe(false);
  });

  it('reads only open and unsettled attempts as active', () => {
    const settled = [attempt('authorize', 'succeeded'), attempt('capture', 'succeeded')];
    expect(needsPaymentAttention(row('confirmed'), settled)).toBe(false);
    expect(needsPaymentAttention(row('confirmed', { paidAmount: 0 }), settled)).toBe(true);
    const unsettled = { ...attempt('capture', 'failed'), retryable: true };
    expect(needsPaymentAttention(row('confirmed', { paidAmount: 0 }), [unsettled])).toBe(false);
    expect(
      needsPaymentAttention(row('confirmed', { paidAmount: 0 }), [attempt('capture', 'timed_out')]),
    ).toBe(false);
  });

  it('flags a cancelled booking whose authorization no cancel released', () => {
    const authorized = attempt('authorize', 'succeeded');
    const unpaid = row('cancelled', { paidAmount: 0 });
    for (const status of ['failed', 'declined'] as const) {
      expect(
        needsPaymentAttention(unpaid, [authorized, attempt('cancel_authorization', status)]),
      ).toBe(true);
    }
    expect(needsPaymentAttention(unpaid, [authorized])).toBe(true);
    const released = [
      authorized,
      attempt('cancel_authorization', 'failed'),
      attempt('cancel_authorization', 'succeeded'),
    ];
    expect(needsPaymentAttention(unpaid, released)).toBe(false);
    // An abandoned action whose cancel failed, when the guest never paid.
    const abandoned = [attempt('authorize', 'failed'), attempt('cancel_authorization', 'failed')];
    expect(needsPaymentAttention(unpaid, abandoned)).toBe(false);
    // Captured, then refunded in full: nothing is reserved.
    const refunded = row('cancelled', { refundedAmount: 10_000 });
    expect(needsPaymentAttention(refunded, [authorized, attempt('capture', 'succeeded')])).toBe(
      false,
    );
  });

  it('flags a booking whose provider reported another amount or currency, even once undone', () => {
    const mismatch = { ...attempt('authorize', 'succeeded'), errorCode: 'amount_mismatch' };
    const released = [mismatch, attempt('cancel_authorization', 'succeeded')];
    expect(needsPaymentAttention(row('cancelled', { paidAmount: 0 }), released)).toBe(true);
    const refunded = row('cancelled', { refundedAmount: 10_000 });
    expect(needsPaymentAttention(refunded, [mismatch, attempt('refund', 'succeeded')])).toBe(true);
    expect(needsPaymentAttention(refunded, [mismatch, refund])).toBe(true);
    const other = { ...attempt('authorize', 'succeeded'), errorCode: 'timeout' };
    expect(needsPaymentAttention(refunded, [other, attempt('refund', 'succeeded')])).toBe(false);
    expect(needsPaymentAttention(row('pending', { paidAmount: 0 }), [mismatch])).toBe(false);
  });

  it('flags an ended booking whose authorize is still undecided, never a pending one', () => {
    expect(needsPaymentAttention(row('cancelled', { paidAmount: 0 }), [authorize])).toBe(true);
    expect(needsPaymentAttention(row('confirmed'), [capture, authorize])).toBe(true);
    expect(needsPaymentAttention(row('pending', { paidAmount: 0 }), [authorize])).toBe(false);
    expect(needsPaymentAttention(row('pending', { paidAmount: 0 }), [])).toBe(false);
  });
});
