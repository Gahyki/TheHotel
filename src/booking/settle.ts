import { HotelError } from '../core/errors.ts';
import type { HotelTx } from '../db/client.ts';
import { localize } from '../i18n/locale.ts';
import { extendHoldForPayment } from '../inventory/hold-rows.ts';
import type {
  AuthorizeRequest,
  PaymentResult,
  PaymentSucceeded,
  RefundRequest,
} from '../payments/port.ts';
import type { ValidGuest } from '../profiles/types.ts';
import {
  type AttemptRow,
  casAttempt,
  insertAttempt,
  lastAttempt,
  patchFor,
  retrieveRequestFor,
} from './attempts.ts';
import { convertHold, InventoryLost } from './conversion.ts';
import { type BookingRow, releaseAndCancel, withBookingLocked } from './records.ts';
import type { PaymentDeps, PaymentInput, ResolveResult } from './types.ts';

export interface PayContext {
  deps: PaymentDeps;
  /** The guest as validated in this request; null when the booking was placed in an earlier one. */
  guest: ValidGuest | null;
  clientIp: string | null;
  token: string | null;
  tally: ResolveResult;
}

export function newTally(): ResolveResult {
  return { settled: 0, confirmed: 0, cancelled: 0, captured: 0, refunded: 0 };
}

/** A result that ends the request: anything but a pending answer the same key may still change. */
function isFinal(result: PaymentResult): boolean {
  return (
    result.outcome === 'success' ||
    result.outcome === 'declined' ||
    (result.outcome === 'error' && !result.retryable)
  );
}

// Authorize

async function authorizeRequest(
  ctx: PayContext,
  booking: BookingRow,
  attempt: AttemptRow,
): Promise<AuthorizeRequest> {
  const property = await ctx.deps.db.orm.public.Property.where({ id: booking.propertyId })
    .select('name')
    .first();
  const name = [booking.guestGivenNameLatin, booking.guestFamilyNameLatin].filter(Boolean);
  return {
    idempotencyKey: attempt.idempotencyKey,
    amountYen: attempt.amountYen,
    currency: 'JPY',
    method: attempt.method,
    paymentToken: ctx.token,
    bookingReference: booking.reference,
    description: `${property ? localize(property.name, 'en') : 'Stay'}, ${booking.checkIn} to ${booking.checkOut}`,
    customer: {
      email: booking.guestEmail ?? '',
      name: name.join(' '),
      phoneE164: booking.guestPhoneE164,
      ip: ctx.clientIp,
    },
    metadata: {
      bookingId: booking.id,
      attemptNo: String(attempt.attemptNo),
      reference: booking.reference,
    },
  };
}

/** Calls authorize for an attempt the caller just marked 'pending', then settles it. */
export async function sendAuthorize(
  ctx: PayContext,
  booking: BookingRow,
  attempt: AttemptRow,
): Promise<void> {
  const result = await ctx.deps.payments.authorize(await authorizeRequest(ctx, booking, attempt));
  await settleAuthorize(ctx, booking.id, attempt, result);
}

/** Applies the provider's answer to an authorize attempt read as `attempt` (compare-and-set). */
export async function settleAuthorize(
  ctx: PayContext,
  bookingId: string,
  attempt: AttemptRow,
  result: PaymentResult,
): Promise<void> {
  if (result.outcome === 'success') return onAuthorized(ctx, bookingId, attempt, result);
  const now = ctx.deps.clock.now();
  const { maxPaymentDeclines } = ctx.deps.settings;
  const ended = await withBookingLocked(ctx.deps.db, bookingId, async (tx, hold, booking) => {
    if (!(await casAttempt(tx, attempt, patchFor(result, now)))) return null;
    if (!isFinal(result) || booking.status !== 'pending') return { settled: isFinal(result) };
    if (result.outcome === 'declined') {
      const { declines } = await tx.orm.public.PaymentAttempt.where({
        bookingId,
        operation: 'authorize',
        status: 'declined',
      }).aggregate((a) => ({ declines: a.count() }));
      if (declines < maxPaymentDeclines && hold.status === 'active') return { settled: true };
      const code = declines < maxPaymentDeclines ? 'hold_expired' : 'attempts_exhausted';
      await releaseAndCancel(tx, hold, booking, {
        by: 'system',
        code,
        holdReason: 'payment_failed',
        now,
      });
      return { settled: true, cancelled: true };
    }
    await releaseAndCancel(tx, hold, booking, {
      by: 'system',
      code: 'provider_error',
      holdReason: 'payment_failed',
      now,
    });
    return { settled: true, cancelled: true };
  });
  if (ended?.settled) ctx.tally.settled += 1;
  if (ended?.cancelled) ctx.tally.cancelled += 1;
}

async function addPaid(tx: HotelTx, bookingId: string, amountYen: number): Promise<void> {
  await tx.orm.public.Booking.where({ id: bookingId }).updateAndCount((b, { fns }) => ({
    paidYen: fns.raw`${b.paidYen} + ${amountYen}`.returns('pg/int4@1'),
  }));
}

/**
 * An authorize succeeded. Confirms through the conversion (in a savepoint) and writes the capture,
 * unless the rooms are gone or the booking was already cancelled: then the payment is undone (a
 * cancel_authorization, or a refund when it was captured).
 */
async function onAuthorized(
  ctx: PayContext,
  bookingId: string,
  attempt: AttemptRow,
  result: PaymentSucceeded,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const captured = result.status === 'captured';
  const next = await withBookingLocked(ctx.deps.db, bookingId, async (tx, hold, booking) => {
    if (!(await casAttempt(tx, attempt, patchFor(result, now)))) return null;
    if (captured) await addPaid(tx, bookingId, attempt.amountYen);
    const payment = {
      bookingId,
      method: attempt.method,
      amountYen: attempt.amountYen,
      providerReference: result.providerReference,
      now,
    };
    const undo = () =>
      insertAttempt(tx, { ...payment, operation: captured ? 'refund' : 'cancel_authorization' });
    if (booking.status !== 'pending') return { undo: await undo(), cancelled: false };
    try {
      await tx.transaction((inner) => convertHold(inner, { hold, booking, guest: ctx.guest, now }));
    } catch (error) {
      if (!(error instanceof InventoryLost)) throw error;
      await releaseAndCancel(tx, hold, booking, {
        by: 'system',
        code: 'inventory_lost',
        holdReason: 'expired',
        now,
      });
      return { undo: await undo(), cancelled: true };
    }
    const capture = captured ? null : await insertAttempt(tx, { ...payment, operation: 'capture' });
    return { capture, confirmed: true };
  });
  if (!next) return;
  ctx.tally.settled += 1;
  if ('confirmed' in next) {
    ctx.tally.confirmed += 1;
    if (next.capture) await sendFollowUp(ctx, next.capture);
    return;
  }
  if (next.cancelled) ctx.tally.cancelled += 1;
  await sendFollowUp(ctx, next.undo);
}

/**
 * Resends an unsettled or stale authorize with its own key, after the payment grace. When the rooms
 * are gone it is not sent again: a pending booking is cancelled (hold_expired) and HOLD_EXPIRED is
 * thrown. The attempt then ends (errorCode hold_expired) only if the provider never saw the key
 * (`unseen`); after an inconclusive lookup it stays unsettled, so a payment that went through after
 * all is undone once retrieve reports it.
 */
async function resendAuthorize(
  ctx: PayContext,
  attempt: AttemptRow,
  unseen: boolean,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const grace = ctx.deps.settings.paymentGraceSeconds;
  const step = await withBookingLocked(
    ctx.deps.db,
    attempt.bookingId,
    async (tx, hold, booking) => {
      const pending = booking.status === 'pending';
      const until = pending ? await extendHoldForPayment(tx, hold, now, grace) : null;
      if (!until) {
        const ended = {
          status: 'failed' as const,
          errorCode: 'hold_expired',
          errorMessage: 'The hold expired before the payment could be sent again.',
          retryable: false,
          completedAt: now,
        };
        if (unseen && !(await casAttempt(tx, attempt, ended))) return null;
        if (pending) {
          await releaseAndCancel(tx, hold, booking, {
            by: 'system',
            code: 'hold_expired',
            holdReason: 'expired',
            now,
          });
        }
        return { ended: unseen, cancelled: pending };
      }
      const resent = { ...attempt, status: 'pending' as const, requestedAt: now, retryable: false };
      const marked = await casAttempt(tx, attempt, {
        status: 'pending',
        requestedAt: now,
        retryable: false,
        errorCode: null,
        errorMessage: null,
        completedAt: null,
      });
      return marked ? { resend: { booking, attempt: resent } } : null;
    },
  );
  if (!step) return;
  if (step.resend) return sendAuthorize(ctx, step.resend.booking, step.resend.attempt);
  if (step.ended) ctx.tally.settled += 1;
  if (!step.cancelled) return;
  ctx.tally.cancelled += 1;
  throw new HotelError('HOLD_EXPIRED', 'The hold expired before the payment finished', {
    bookingId: attempt.bookingId,
  });
}

/**
 * A requires_action authorize whose hold expired: in one transaction the attempt fails
 * (action_expired), the booking is cancelled (hold_expired), the hold and its nights are released
 * and a pending cancel_authorization is written for `providerReference`, the session's latest
 * reference; then it is sent.
 */
async function abandonAction(
  ctx: PayContext,
  attempt: AttemptRow,
  providerReference: string | null,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const cancel = await withBookingLocked(
    ctx.deps.db,
    attempt.bookingId,
    async (tx, hold, booking) => {
      const ended = await casAttempt(tx, attempt, {
        status: 'failed',
        errorCode: 'action_expired',
        errorMessage: 'The guest did not finish the payment before the hold expired.',
        retryable: false,
        action: null,
        providerReference,
        completedAt: now,
      });
      if (!ended) return null;
      if (booking.status === 'pending') {
        await releaseAndCancel(tx, hold, booking, {
          by: 'system',
          code: 'hold_expired',
          holdReason: 'expired',
          now,
        });
      }
      return insertAttempt(tx, {
        bookingId: attempt.bookingId,
        operation: 'cancel_authorization',
        method: attempt.method,
        amountYen: attempt.amountYen,
        providerReference,
        now,
      });
    },
  );
  if (!cancel) return;
  ctx.tally.settled += 1;
  ctx.tally.cancelled += 1;
  await sendFollowUp(ctx, cancel);
}

async function holdHasExpired(ctx: PayContext, bookingId: string, now: Date): Promise<boolean> {
  const { orm } = ctx.deps.db;
  const booking = await orm.public.Booking.where({ id: bookingId }).select('holdId').first();
  const hold = booking
    ? await orm.public.Hold.where({ id: booking.holdId }).select('status', 'expiresAt').first()
    : null;
  return hold?.status !== 'active' || hold.expiresAt <= now;
}

/**
 * An open or unsettled authorize: asks retrieve first. A final answer settles it; an open action is
 * kept while the hold lasts and abandoned after; otherwise the same request is sent again. An
 * abandoned action whose cancel failed only waits for the provider's final answer.
 */
export async function settleOpenAuthorize(ctx: PayContext, attempt: AttemptRow): Promise<void> {
  if (attempt.errorCode === 'action_expired') return recheckAbandonedAuthorize(ctx, attempt);
  const result = await ctx.deps.payments.retrieve(retrieveRequestFor(attempt));
  if (result && isFinal(result)) return settleAuthorize(ctx, attempt.bookingId, attempt, result);
  const action = result?.outcome === 'action_required' ? result : null;
  if (attempt.status !== 'requires_action' && !action) {
    return resendAuthorize(ctx, attempt, result === null);
  }
  if (result && !action) return;
  const now = ctx.deps.clock.now();
  if (await holdHasExpired(ctx, attempt.bookingId, now)) {
    return abandonAction(ctx, attempt, action?.providerReference ?? attempt.providerReference);
  }
  const changed =
    action &&
    (attempt.status !== 'requires_action' ||
      attempt.providerReference !== action.providerReference ||
      JSON.stringify(attempt.action) !== JSON.stringify(action.action));
  if (changed) {
    await withBookingLocked(ctx.deps.db, attempt.bookingId, (tx) =>
      casAttempt(tx, attempt, patchFor(action, now)),
    );
  }
}

/**
 * A declined last authorize: attempt n+1 with a new key (and maybe another method), after the
 * payment grace. When the hold has lost its rooms the booking is cancelled (hold_expired) and
 * HOLD_EXPIRED is thrown.
 */
export async function startNewAttempt(
  ctx: PayContext,
  bookingId: string,
  payment: PaymentInput | undefined,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const grace = ctx.deps.settings.paymentGraceSeconds;
  const started = await withBookingLocked(ctx.deps.db, bookingId, async (tx, hold, booking) => {
    if (booking.status !== 'pending') return null;
    const last = await lastAttempt(tx, bookingId, 'authorize');
    if (last?.status !== 'declined') return null;
    const until = await extendHoldForPayment(tx, hold, now, grace);
    if (!until) {
      await releaseAndCancel(tx, hold, booking, {
        by: 'system',
        code: 'hold_expired',
        holdReason: 'expired',
        now,
      });
      return { expired: true as const };
    }
    const method = payment?.method ?? last.method;
    if (method !== booking.paymentMethod) {
      await tx.orm.public.Booking.where({ id: bookingId }).updateAndCount({
        paymentMethod: method,
      });
    }
    const attempt = await insertAttempt(tx, {
      bookingId,
      operation: 'authorize',
      method,
      amountYen: booking.totalYen,
      providerReference: null,
      now,
    });
    return { booking: { ...booking, paymentMethod: method }, attempt };
  });
  if (!started) return;
  if ('expired' in started) {
    ctx.tally.cancelled += 1;
    throw new HotelError('HOLD_EXPIRED', 'The hold expired before the payment finished', {
      bookingId,
    });
  }
  await sendAuthorize(ctx, started.booking, started.attempt);
}

// Capture, refund, cancel_authorization

function refundReason(booking: Pick<BookingRow, 'cancellationCode'>): RefundRequest['reason'] {
  if (booking.cancellationCode === 'staff_cancelled') return 'admin_cancellation';
  if (booking.cancellationCode === 'inventory_lost') return 'inventory_lost';
  return 'other';
}

/** Calls the port for a pending capture, refund or cancel_authorization and settles the attempt. */
export async function sendFollowUp(ctx: PayContext, attempt: AttemptRow): Promise<PaymentResult> {
  const { payments } = ctx.deps;
  const base = {
    idempotencyKey: attempt.idempotencyKey,
    providerReference: attempt.providerReference ?? '',
  };
  let result: PaymentResult;
  if (attempt.operation === 'capture') {
    result = await payments.capture({ ...base, amountYen: attempt.amountYen, currency: 'JPY' });
  } else if (attempt.operation === 'refund') {
    const booking = await ctx.deps.db.orm.public.Booking.where({ id: attempt.bookingId })
      .select('cancellationCode')
      .first();
    result = await payments.refund({
      ...base,
      amountYen: attempt.amountYen,
      currency: 'JPY',
      reason: booking ? refundReason(booking) : 'other',
    });
  } else {
    result = await payments.cancelAuthorization(base);
  }
  await settleFollowUp(ctx, attempt, result);
  return result;
}

/** After its cancel failed, an abandoned authorize is unsettled again: the guest may have paid. */
async function reopenAbandonedAuthorize(
  tx: HotelTx,
  bookingId: string,
): Promise<AttemptRow | null> {
  const authorize = await lastAttempt(tx, bookingId, 'authorize');
  if (authorize?.status !== 'failed' || authorize.errorCode !== 'action_expired') return null;
  const reopened = await casAttempt(tx, authorize, { retryable: true });
  return reopened ? { ...authorize, retryable: true } : null;
}

/**
 * Applies a capture, refund or cancel_authorization answer. paidYen and refundedYen move only on a
 * success. When the cancel_authorization of an abandoned action fails, the same transaction makes
 * the authorize unsettled again, and retrieve on its key decides whether the guest paid after all.
 */
export async function settleFollowUp(
  ctx: PayContext,
  attempt: AttemptRow,
  result: PaymentResult,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const settled = await withBookingLocked(ctx.deps.db, attempt.bookingId, async (tx) => {
    if (!(await casAttempt(tx, attempt, patchFor(result, now)))) return null;
    if (result.outcome !== 'success') {
      if (!isFinal(result)) return { end: 'open' as const, abandoned: null };
      const abandoned =
        attempt.operation === 'cancel_authorization'
          ? await reopenAbandonedAuthorize(tx, attempt.bookingId)
          : null;
      return { end: 'failed' as const, abandoned };
    }
    if (attempt.operation === 'capture') {
      await addPaid(tx, attempt.bookingId, attempt.amountYen);
    } else if (attempt.operation === 'refund') {
      await tx.orm.public.Booking.where({ id: attempt.bookingId }).updateAndCount((b, { fns }) => ({
        refundedYen: fns.raw`${b.refundedYen} + ${attempt.amountYen}`.returns('pg/int4@1'),
      }));
    }
    return { end: 'succeeded' as const, abandoned: null };
  });
  if (!settled) return;
  if (settled.end !== 'open') ctx.tally.settled += 1;
  if (settled.end === 'succeeded' && attempt.operation === 'capture') ctx.tally.captured += 1;
  if (settled.end === 'succeeded' && attempt.operation === 'refund') ctx.tally.refunded += 1;
  if (settled.abandoned) await recheckAbandonedAuthorize(ctx, settled.abandoned);
}

/**
 * An abandoned authorize whose cancel failed: a success (the guest finished just in time) is a late
 * success on a cancelled booking and is undone; a final answer, or none, ends it; an open or
 * inconclusive one leaves it unsettled for the next resolver run.
 */
async function recheckAbandonedAuthorize(ctx: PayContext, authorize: AttemptRow): Promise<void> {
  const result = await ctx.deps.payments.retrieve(retrieveRequestFor(authorize));
  if (result?.outcome === 'success') {
    return onAuthorized(ctx, authorize.bookingId, authorize, result);
  }
  if (result && !isFinal(result)) return;
  const ended = await withBookingLocked(ctx.deps.db, authorize.bookingId, (tx) =>
    casAttempt(tx, authorize, { retryable: false }),
  );
  if (ended) ctx.tally.settled += 1;
}

/** An unsettled or stale capture, refund or cancel_authorization: retrieve, else resend its key. */
export async function settleOpenFollowUp(ctx: PayContext, attempt: AttemptRow): Promise<void> {
  const result = await ctx.deps.payments.retrieve(retrieveRequestFor(attempt));
  if (result && isFinal(result)) return settleFollowUp(ctx, attempt, result);
  const now = ctx.deps.clock.now();
  const resent = await withBookingLocked(ctx.deps.db, attempt.bookingId, async (tx) => {
    const marked = await casAttempt(tx, attempt, {
      status: 'pending',
      requestedAt: now,
      retryable: false,
      errorCode: null,
      errorMessage: null,
      completedAt: null,
    });
    return marked ? { ...attempt, status: 'pending' as const, requestedAt: now } : null;
  });
  if (resent) await sendFollowUp(ctx, resent);
}
