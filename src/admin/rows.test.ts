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
  const authorize = { operation: 'authorize' as const };
  const capture = { operation: 'capture' as const };
  const refund = { operation: 'refund' as const };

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

  it('flags an ended booking whose authorize is still undecided, never a pending one', () => {
    expect(needsPaymentAttention(row('cancelled', { paidAmount: 0 }), [authorize])).toBe(true);
    expect(needsPaymentAttention(row('confirmed'), [capture, authorize])).toBe(true);
    expect(needsPaymentAttention(row('pending', { paidAmount: 0 }), [authorize])).toBe(false);
    expect(needsPaymentAttention(row('pending', { paidAmount: 0 }), [])).toBe(false);
  });
});
