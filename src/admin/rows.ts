import type { BookingStatus } from '../core/types.ts';
import type { PaymentOperation } from '../payments/port.ts';
import { writesFamilyNameFirst } from '../profiles/validation.ts';
import { isUuid } from '../search/views.ts';

/** Opaque page cursor: the last row's createdAt and id, base64url. */
export function encodeBookingCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}

export function decodeBookingCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [at, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(at ?? '');
  if (rest.length > 0 || !isUuid(id) || Number.isNaN(createdAt.getTime())) return null;
  if (createdAt.toISOString() !== at) return null;
  return { createdAt, id };
}

/**
 * The guest's name for staff: as typed, in the greeting's order (writesFamilyNameFirst), with the
 * Latin-script name after it when that differs: "林 美玲 (Meiling Lin)", "José García (Jose Garcia)",
 * "Emma Wilson". Null once the booking was anonymized.
 */
export function staffGuestName(guest: {
  guestGivenName: string | null;
  guestFamilyName: string | null;
  guestGivenNameLatin: string | null;
  guestFamilyNameLatin: string | null;
}): string | null {
  const join = (...parts: Array<string | null>) =>
    parts.filter((part): part is string => !!part).join(' ');
  const given = guest.guestGivenName;
  const family = guest.guestFamilyName;
  const latin = join(guest.guestGivenNameLatin, guest.guestFamilyNameLatin);
  const native = writesFamilyNameFirst(family ?? '', given ?? '')
    ? join(family, given)
    : join(given, family);
  if (!native) return latin || null;
  return native === latin || !latin ? native : `${native} (${latin})`;
}

/** AdminBookingRow.paymentAttention, from the booking and its open or unsettled attempts. */
export function needsPaymentAttention(
  row: {
    status: BookingStatus;
    total: number;
    paidAmount: number;
    refundedAmount: number;
    cancellationFee: number | null;
  },
  active: ReadonlyArray<{ operation: PaymentOperation }>,
): boolean {
  if (row.status === 'pending') return false;
  if (active.length > 0) return active.some((attempt) => attempt.operation === 'authorize');
  if (row.status === 'cancelled') {
    return row.refundedAmount < row.paidAmount - (row.cancellationFee ?? 0);
  }
  return row.paidAmount < row.total;
}
