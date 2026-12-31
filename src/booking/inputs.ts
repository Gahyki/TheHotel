import { type FieldIssue, validationError } from '../core/errors.ts';
import {
  PAYMENT_TOKEN_MAX_LENGTH,
  type PaymentMethod,
  type ProviderReturn,
} from '../payments/port.ts';
import { isStorableWithin } from '../search/views.ts';
import type { PaymentInput } from './types.ts';

const MAX_PROVIDER_RETURN_ENTRIES = 20;
const MAX_PROVIDER_RETURN_NAME = 64;
const MAX_PROVIDER_RETURN_VALUE = 2_048;
const MAX_CANCEL_REASON = 1_000;

/**
 * A method the site registered (settings.paymentMethods), and a token of at most
 * PAYMENT_TOKEN_MAX_LENGTH characters Postgres stores.
 */
export function parsePayment(
  payment: PaymentInput | undefined,
  methods: readonly PaymentMethod[],
): {
  method: PaymentMethod;
  token: string | null;
} {
  const issues: FieldIssue[] = [];
  if (!(methods as readonly unknown[]).includes(payment?.method)) {
    issues.push({ path: 'payment.method', code: 'VALIDATION_FAILED' });
  }
  const token = payment?.token ?? null;
  const storable = typeof token === 'string' && isStorableWithin(token, PAYMENT_TOKEN_MAX_LENGTH);
  if (token !== null && !storable)
    issues.push({ path: 'payment.token', code: 'VALIDATION_FAILED' });
  if (issues.length > 0) throw validationError(issues);
  return { method: payment?.method as PaymentMethod, token };
}

/**
 * The provider's return query as string pairs: at most 20, names up to 64 characters, values up to
 * 2,048 characters, all text jsonb stores. Null when absent or empty (a reload of a return page
 * whose query is gone is no return).
 */
export function parseProviderReturn(value: unknown): ProviderReturn | null {
  if (value === undefined || value === null) return null;
  const entries = typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : null;
  const valid =
    entries !== null &&
    entries.length <= MAX_PROVIDER_RETURN_ENTRIES &&
    entries.every(
      ([name, entry]) =>
        isStorableWithin(name, MAX_PROVIDER_RETURN_NAME) &&
        typeof entry === 'string' &&
        isStorableWithin(entry, MAX_PROVIDER_RETURN_VALUE),
    );
  if (!valid) throw validationError([{ path: 'providerReturn', code: 'VALIDATION_FAILED' }]);
  return entries.length === 0 ? null : (value as ProviderReturn);
}

/** Staff's cancellation note: at most 1,000 characters Postgres stores, or null. */
export function parseCancelReason(reason: unknown): string | null {
  if (reason === undefined || reason === null) return null;
  if (typeof reason !== 'string' || !isStorableWithin(reason, MAX_CANCEL_REASON)) {
    throw validationError([{ path: 'reason', code: 'VALIDATION_FAILED' }]);
  }
  return reason;
}
