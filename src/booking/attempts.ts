import { and, or } from '@prisma/orm-postgres/orm-client';
import type { HotelQueryable, HotelTx } from '../db/client.ts';
import { toJsonColumn } from '../db/json.ts';
import {
  type PaymentAction,
  type PaymentMethod,
  type PaymentOperation,
  type PaymentResult,
  type ProviderReturn,
  paymentIdempotencyKey,
  type RetrieveRequest,
} from '../payments/port.ts';
import type { PaymentAttemptStatus } from './types.ts';

export async function listAttempts(db: HotelQueryable, bookingId: string) {
  return db.orm.public.PaymentAttempt.where({ bookingId }).all();
}

export type AttemptRow = Awaited<ReturnType<typeof listAttempts>>[number];

const OPERATION_ORDER: readonly PaymentOperation[] = [
  'authorize',
  'capture',
  'cancel_authorization',
  'refund',
];

export function sortAttempts<T extends Pick<AttemptRow, 'operation' | 'attemptNo'>>(
  attempts: readonly T[],
): T[] {
  return [...attempts].sort(
    (a, b) =>
      OPERATION_ORDER.indexOf(a.operation) - OPERATION_ORDER.indexOf(b.operation) ||
      a.attemptNo - b.attemptNo,
  );
}

/** Open: the call is in flight or the guest is at the provider. */
export function isOpen(attempt: Pick<AttemptRow, 'status'>): boolean {
  return attempt.status === 'pending' || attempt.status === 'requires_action';
}

/** Unsettled: the same request may still succeed. */
export function isUnsettled(attempt: Pick<AttemptRow, 'status' | 'retryable'>): boolean {
  return attempt.status === 'timed_out' || (attempt.status === 'failed' && attempt.retryable);
}

/** Open or unsettled: money may still move. hasActivePayment asks the same in SQL. */
export function isActivePayment(attempt: Pick<AttemptRow, 'status' | 'retryable'>): boolean {
  return isOpen(attempt) || isUnsettled(attempt);
}

/** True while any attempt of the booking is open or unsettled. */
export async function hasActivePayment(db: HotelQueryable, bookingId: string): Promise<boolean> {
  const active = await db.orm.public.PaymentAttempt.where({ bookingId })
    .where((a) =>
      or(
        a.status.in(['pending', 'requires_action', 'timed_out']),
        and(a.status.eq('failed'), a.retryable.eq(true)),
      ),
    )
    .select('id')
    .first();
  return active !== null;
}

export async function lastAttempt(
  db: HotelQueryable,
  bookingId: string,
  operation: PaymentOperation,
): Promise<AttemptRow | null> {
  return db.orm.public.PaymentAttempt.where({ bookingId, operation })
    .orderBy((a) => a.attemptNo.desc())
    .first();
}

/** A new 'pending' attempt numbered after the operation's last one. Under the booking's Hold lock. */
export async function insertAttempt(
  tx: HotelTx,
  input: {
    bookingId: string;
    operation: PaymentOperation;
    method: PaymentMethod;
    amount: number;
    /** The booking's currency. */
    currency: string;
    providerReference: string | null;
    /** Authorize only: sent again with every resend of its key. */
    paymentToken?: string | null;
    now: Date;
  },
): Promise<AttemptRow> {
  const last = await lastAttempt(tx, input.bookingId, input.operation);
  const attemptNo = (last?.attemptNo ?? 0) + 1;
  return tx.orm.public.PaymentAttempt.create({
    bookingId: input.bookingId,
    operation: input.operation,
    attemptNo,
    method: input.method,
    status: 'pending',
    amount: input.amount,
    currency: input.currency,
    idempotencyKey: paymentIdempotencyKey(input.bookingId, input.operation, attemptNo),
    providerReference: input.providerReference,
    paymentToken: input.paymentToken ?? null,
    requestedAt: input.now,
  });
}

export interface AttemptPatch {
  status?: PaymentAttemptStatus;
  providerReference?: string | null;
  declineCode?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryable?: boolean;
  providerResponse?: Readonly<Record<string, unknown>> | null;
  providerReturn?: ProviderReturn | null;
  action?: PaymentAction | null;
  requestedAt?: Date;
  completedAt?: Date | null;
}

function columns(patch: AttemptPatch) {
  const { providerResponse, providerReturn, action, ...rest } = patch;
  return {
    ...rest,
    ...(providerResponse === undefined
      ? {}
      : { providerResponse: providerResponse === null ? null : toJsonColumn(providerResponse) }),
    ...(providerReturn === undefined
      ? {}
      : { providerReturn: providerReturn === null ? null : toJsonColumn(providerReturn) }),
    ...(action === undefined ? {} : { action: action === null ? null : toJsonColumn(action) }),
  };
}

/**
 * Compare-and-set: applies the patch only while the attempt still has the status (and requestedAt)
 * it had when read. False means another settler got there first.
 */
export async function casAttempt(
  tx: HotelTx,
  attempt: Pick<AttemptRow, 'id' | 'status' | 'requestedAt'>,
  patch: AttemptPatch,
): Promise<boolean> {
  const changed = await tx.orm.public.PaymentAttempt.where({
    id: attempt.id,
    status: attempt.status,
    requestedAt: attempt.requestedAt,
  }).updateAndCount(columns(patch));
  return changed === 1;
}

/** The attempt's columns after the provider answered `result`. */
export function patchFor(result: PaymentResult, now: Date): AttemptPatch {
  switch (result.outcome) {
    case 'success':
      return {
        status: 'succeeded',
        providerReference: result.providerReference,
        providerResponse: result.providerResponse,
        declineCode: null,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        action: null,
        completedAt: now,
      };
    case 'action_required':
      return {
        status: 'requires_action',
        providerReference: result.providerReference,
        providerResponse: result.providerResponse,
        action: result.action,
        errorCode: null,
        errorMessage: null,
        retryable: false,
      };
    case 'declined':
      return {
        status: 'declined',
        declineCode: result.declineCode,
        errorMessage: result.message,
        providerResponse: result.providerResponse,
        ...(result.providerReference ? { providerReference: result.providerReference } : {}),
        retryable: false,
        action: null,
        completedAt: now,
      };
    case 'timeout':
      return { status: 'timed_out', errorCode: 'timeout', errorMessage: null, retryable: false };
    case 'error':
      return {
        status: 'failed',
        errorCode: result.errorCode,
        errorMessage: result.message,
        retryable: result.retryable,
        providerResponse: result.providerResponse,
        action: null,
        completedAt: result.retryable ? null : now,
      };
  }
}

/** The same name/value pairs, in any order (jsonb keeps its own key order). */
export function sameProviderReturn(stored: unknown, other: ProviderReturn | null): boolean {
  if (stored === null || other === null) return stored === other;
  const pairs = stored as ProviderReturn;
  const names = Object.keys(other);
  return (
    Object.keys(pairs).length === names.length && names.every((name) => pairs[name] === other[name])
  );
}

/** What the provider is asked about an attempt: its key, latest reference, method, amount, return. */
export function retrieveRequestFor(attempt: AttemptRow): RetrieveRequest {
  return {
    idempotencyKey: attempt.idempotencyKey,
    operation: attempt.operation,
    providerReference: attempt.providerReference,
    method: attempt.method,
    amount: attempt.amount,
    currency: attempt.currency,
    providerReturn:
      attempt.operation === 'authorize'
        ? ((attempt.providerReturn as ProviderReturn | null) ?? null)
        : null,
  };
}
