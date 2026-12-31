import { isMoney } from '../core/money.ts';
import type { HotelSettings, PaymentDescriptionInput } from '../core/settings.ts';
import type { IsoDate, LocalizedText } from '../core/types.ts';
import type { HotelTx } from '../db/client.ts';
import { i18nFor } from '../i18n/i18n.ts';
import { endHoldByLastSend, extendHoldForPayment } from '../inventory/hold-rows.ts';
import type {
  AuthorizeRequest,
  PaymentDeclined,
  PaymentFailed,
  PaymentResult,
  PaymentSucceeded,
  ProviderReturn,
  RefundRequest,
} from '../payments/port.ts';
import type { ValidGuest } from '../profiles/types.ts';
import {
  type AttemptPatch,
  type AttemptRow,
  casAttempt,
  insertAttempt,
  lastAttempt,
  patchFor,
  retrieveRequestFor,
  sameProviderReturn,
} from './attempts.ts';
import { convertHold, InventoryLost } from './conversion.ts';
import { type BookingRow, releaseAndCancel, withBookingLocked } from './records.ts';
import type { PaymentDeps, PaymentInput, ResolveResult } from './types.ts';

export interface PayContext {
  deps: PaymentDeps;
  /** The guest as validated in this request; null when the booking was placed in an earlier one. */
  guest: ValidGuest | null;
  clientIp: string | null;
  tally: ResolveResult;
  /**
   * A port call that rejects (a programming error in the adapter). 'throw' in the resolver: a
   * PortCallRejected naming the attempt it was for, which the resolver counts and reports. 'record'
   * in a guest or staff request, whose own write has committed: it counts as a retryable error
   * (adapter_rejected), so the request answers from the booking and the resolver takes it up.
   */
  rejections: 'throw' | 'record';
}

export function newTally(): ResolveResult {
  return { settled: 0, confirmed: 0, cancelled: 0, captured: 0, refunded: 0, failed: 0 };
}

/** A payment port call that rejected, with the attempt it was made for. */
export class PortCallRejected extends Error {
  readonly attempt: AttemptRow;
  constructor(attempt: AttemptRow, options: { cause: unknown }) {
    super(`The payment port rejected the ${attempt.operation} call`, options);
    this.attempt = attempt;
  }
}

async function callPort<T extends PaymentResult | null>(
  ctx: PayContext,
  attempt: AttemptRow,
  call: () => Promise<T>,
): Promise<T | PaymentFailed> {
  try {
    return await call();
  } catch (cause) {
    if (ctx.rejections === 'throw') throw new PortCallRejected(attempt, { cause });
    return {
      outcome: 'error',
      operation: attempt.operation,
      errorCode: 'adapter_rejected',
      message: 'The payment adapter threw instead of answering.',
      retryable: true,
      providerResponse: {},
    };
  }
}

/**
 * The last moment an authorize is sent for the booking: paymentAttemptStaleSeconds (the longest a
 * call may stay in flight) before its paymentDeadline. The declined and pending answers' payBefore
 * is no later.
 */
export function lastSendAt(
  paymentDeadline: Date,
  settings: Pick<HotelSettings, 'paymentAttemptStaleSeconds'>,
): Date {
  return new Date(paymentDeadline.getTime() - settings.paymentAttemptStaleSeconds * 1000);
}

/** A result that ends the request: anything but a pending answer the same key may still change. */
function isFinal(result: PaymentResult): boolean {
  return (
    result.outcome === 'success' ||
    result.outcome === 'declined' ||
    (result.outcome === 'error' && !result.retryable)
  );
}

function lookUp(ctx: PayContext, attempt: AttemptRow): Promise<PaymentResult | null> {
  return callPort(ctx, attempt, () => ctx.deps.payments.retrieve(retrieveRequestFor(attempt)));
}

/** What retrieve may settle an attempt with: never a failed lookup (timeout or error). */
function isSettledRecord(
  result: PaymentResult | null,
): result is PaymentSucceeded | PaymentDeclined {
  return result?.outcome === 'success' || result?.outcome === 'declined';
}

// Authorize

/**
 * settings.paymentDescription for the booking, else the property's name in the default locale and
 * the dates, in no language's words.
 */
export function paymentDescriptionFor(
  settings: Pick<HotelSettings, 'i18n' | 'paymentDescription'>,
  input: PaymentDescriptionInput,
): string {
  if (settings.paymentDescription) {
    const description = settings.paymentDescription(input);
    if (typeof description !== 'string') throw new Error('paymentDescription must return text');
    return description;
  }
  const i18n = i18nFor(settings);
  const name = i18n.localize(input.propertyName, i18n.defaultLocale);
  return `${name}, ${input.checkIn} – ${input.checkOut}`;
}

/** The booking's stored description; bookings placed before it was kept work it out again. */
async function descriptionOf(ctx: PayContext, booking: BookingRow): Promise<string> {
  if (booking.paymentDescription !== null) return booking.paymentDescription;
  const property = await ctx.deps.db.orm.public.Property.where({ id: booking.propertyId })
    .select('name')
    .first();
  return paymentDescriptionFor(ctx.deps.settings, {
    reference: booking.reference,
    propertyName: (property?.name ?? { en: booking.reference }) as LocalizedText,
    checkIn: booking.checkIn as IsoDate,
    checkOut: booking.checkOut as IsoDate,
  });
}

async function authorizeRequest(
  ctx: PayContext,
  booking: BookingRow,
  attempt: AttemptRow,
): Promise<AuthorizeRequest> {
  // Each part in Latin script where the guest gave it so, else as typed (the site may ask for none).
  const name = [
    booking.guestGivenNameLatin ?? booking.guestGivenName,
    booking.guestFamilyNameLatin ?? booking.guestFamilyName,
  ].filter(Boolean);
  return {
    idempotencyKey: attempt.idempotencyKey,
    amount: attempt.amount,
    currency: attempt.currency,
    method: attempt.method,
    paymentToken: attempt.paymentToken,
    bookingReference: booking.reference,
    description: await descriptionOf(ctx, booking),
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
  const request = await authorizeRequest(ctx, booking, attempt);
  const result = await callPort(ctx, attempt, () => ctx.deps.payments.authorize(request));
  await settleAuthorize(ctx, booking.id, attempt, result);
}

/**
 * Applies the provider's answer to an authorize attempt read as `attempt` (compare-and-set). A
 * decline that leaves the booking pending ends its hold by lastSendAt (endHoldByLastSend): nothing
 * is in flight, so the rooms are back on sale by the answer's payBefore.
 */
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
      if (declines < maxPaymentDeclines && hold.status === 'active') {
        await endHoldByLastSend(tx, hold, lastSendAt(booking.paymentDeadline, ctx.deps.settings));
        return { settled: true };
      }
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

async function addPaid(tx: HotelTx, bookingId: string, amount: number): Promise<void> {
  await tx.orm.public.Booking.where({ id: bookingId }).updateAndCount((b, { fns }) => ({
    paidAmount: fns.raw`${b.paidAmount} + ${amount}`.returns('pg/int8number@1'),
  }));
}

/**
 * How a success is recorded. `amount` is what it moved: the amount the provider reports when that
 * is money in the attempt's currency (any letter case), else the attempt's. Another amount or
 * currency than the attempt asked for (an adapter's unit bug, a partial approval) keeps errorCode
 * amount_mismatch, which the admin list flags.
 */
function recordedSuccess(result: PaymentSucceeded, attempt: AttemptRow, now: Date) {
  const currency = String(result.currency).toUpperCase() === attempt.currency.toUpperCase();
  const matches = currency && result.amount === attempt.amount;
  const amount = currency && isMoney(result.amount) ? result.amount : attempt.amount;
  const patch = matches
    ? patchFor(result, now)
    : {
        ...patchFor(result, now),
        errorCode: 'amount_mismatch',
        errorMessage: `The provider reported ${result.amount} ${result.currency}.`,
      };
  return { matches, amount, patch };
}

/**
 * An authorize succeeded. Confirms through the conversion (in a savepoint) and writes the capture,
 * unless the rooms are gone, the booking was already cancelled or the provider reports another
 * amount or currency (recordedSuccess; the booking is then cancelled, provider_error): then the
 * payment is undone (a cancel_authorization, or a refund when it was captured). paidAmount and the
 * undo take the recorded amount, so a refund returns all the provider says it took.
 */
async function onAuthorized(
  ctx: PayContext,
  bookingId: string,
  attempt: AttemptRow,
  result: PaymentSucceeded,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const captured = result.status === 'captured';
  const { matches, amount, patch } = recordedSuccess(result, attempt, now);
  const next = await withBookingLocked(ctx.deps.db, bookingId, async (tx, hold, booking) => {
    if (!(await casAttempt(tx, attempt, patch))) return null;
    if (captured) await addPaid(tx, bookingId, amount);
    const payment = {
      bookingId,
      method: attempt.method,
      amount,
      currency: attempt.currency,
      providerReference: result.providerReference,
      now,
    };
    const undo = () =>
      insertAttempt(tx, { ...payment, operation: captured ? 'refund' : 'cancel_authorization' });
    if (booking.status !== 'pending') return { undo: await undo(), cancelled: false };
    if (!matches) {
      await releaseAndCancel(tx, hold, booking, {
        by: 'system',
        code: 'provider_error',
        holdReason: 'payment_failed',
        now,
      });
      return { undo: await undo(), cancelled: true };
    }
    try {
      await tx.transaction((inner) =>
        convertHold(inner, { hold, booking, guest: ctx.guest, now, settings: ctx.deps.settings }),
      );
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
 * Resends an unsettled or stale authorize with its own key, token and amount, after the payment
 * grace. When the rooms are gone, or the booking's paymentDeadline leaves it less than
 * paymentAttemptStaleSeconds (the longest it may stay in flight), it is not sent again: a pending
 * booking is cancelled (hold_expired). The attempt then ends (errorCode hold_expired) only if the
 * provider never saw the key (`unseen`); after an inconclusive lookup it stays unsettled and its
 * requestedAt moves, so a payment that went through after all is undone once retrieve reports it,
 * and it waits behind the others meanwhile.
 */
async function resendAuthorize(
  ctx: PayContext,
  attempt: AttemptRow,
  unseen: boolean,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const step = await withBookingLocked(
    ctx.deps.db,
    attempt.bookingId,
    async (tx, hold, booking) => {
      const pending = booking.status === 'pending';
      const until = pending
        ? await extendHoldForPayment(tx, hold, now, ctx.deps.settings, booking.paymentDeadline)
        : null;
      if (!until) {
        const ended = {
          status: 'failed' as const,
          errorCode: 'hold_expired',
          errorMessage: 'The hold expired before the payment could be sent again.',
          retryable: false,
          completedAt: now,
        };
        if (!(await casAttempt(tx, attempt, unseen ? ended : { requestedAt: now }))) return null;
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
  if (step.cancelled) ctx.tally.cancelled += 1;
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
        amount: attempt.amount,
        currency: attempt.currency,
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
 * An open or unsettled authorize: asks retrieve first. A success or decline settles it.
 * `newerReturn`, a return the guest brought that differs from the stored one, replaces it when the
 * stored one leaves the action open (it cannot finish it) and the stored one is still on the
 * attempt; then retrieve is asked with it, before the hold's expiry is looked at. An open action is
 * kept while the hold lasts and abandoned after; so is a requires_action attempt whose lookup
 * failed (the cancel then decides). Otherwise the same request is sent again: a failed lookup
 * (timeout or error) is never taken as the answer. An abandoned action whose cancel failed is only
 * looked up again.
 */
export async function settleOpenAuthorize(
  ctx: PayContext,
  attempt: AttemptRow,
  newerReturn: ProviderReturn | null = null,
): Promise<void> {
  if (attempt.errorCode === 'action_expired') return recheckAbandonedAuthorize(ctx, attempt);
  const found = await lookUp(ctx, attempt);
  if (isSettledRecord(found)) return settleAuthorize(ctx, attempt.bookingId, attempt, found);
  const action = found?.outcome === 'action_required' ? found : null;
  if (attempt.status !== 'requires_action' && !action) {
    return resendAuthorize(ctx, attempt, found === null);
  }
  const now = ctx.deps.clock.now();
  const changed =
    action &&
    (attempt.status !== 'requires_action' ||
      attempt.providerReference !== action.providerReference ||
      JSON.stringify(attempt.action) !== JSON.stringify(action.action));
  if (action && newerReturn) {
    const replaced = await replaceProviderReturn(ctx, attempt, {
      ...(changed ? patchFor(action, now) : {}),
      providerReturn: newerReturn,
    });
    if (replaced) await settleOpenAuthorize(ctx, replaced);
    return;
  }
  if (await holdHasExpired(ctx, attempt.bookingId, now)) {
    return abandonAction(ctx, attempt, action?.providerReference ?? attempt.providerReference);
  }
  if (changed) {
    await withBookingLocked(ctx.deps.db, attempt.bookingId, (tx) =>
      casAttempt(tx, attempt, patchFor(action, now)),
    );
  }
}

/**
 * Applies `patch` (with the newer return) to the attempt read again under the lock, so a resolver
 * that only moved it back in its queue does not lose the return, while it is still open with the
 * return it was looked up with; null when another request replaced that return first or a settler
 * ended the action.
 */
async function replaceProviderReturn(
  ctx: PayContext,
  attempt: AttemptRow,
  patch: AttemptPatch,
): Promise<AttemptRow | null> {
  return withBookingLocked(ctx.deps.db, attempt.bookingId, async (tx) => {
    const attempts = tx.orm.public.PaymentAttempt;
    const current = await attempts.where({ id: attempt.id }).first();
    const stored = (attempt.providerReturn as ProviderReturn | null) ?? null;
    if (current?.status !== 'requires_action') return null;
    if (!sameProviderReturn(current.providerReturn, stored)) return null;
    if (!(await casAttempt(tx, current, patch))) return null;
    return attempts.where({ id: attempt.id }).first();
  });
}

/**
 * After `declined`, the booking's last authorize as the caller judged it: attempt n+1 with a new
 * key, the payment's method and token, after the payment grace. Nothing when, under the lock, the
 * last authorize is another attempt (a concurrent retry started one) or no longer declined. When
 * the hold has lost its rooms, or the paymentDeadline leaves the call less than
 * paymentAttemptStaleSeconds, the booking is cancelled (hold_expired) instead.
 */
export async function startNewAttempt(
  ctx: PayContext,
  declined: AttemptRow,
  payment: PaymentInput,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const { bookingId } = declined;
  const started = await withBookingLocked(ctx.deps.db, bookingId, async (tx, hold, booking) => {
    if (booking.status !== 'pending') return null;
    const last = await lastAttempt(tx, bookingId, 'authorize');
    if (last?.id !== declined.id || last.status !== 'declined') return null;
    const until = await extendHoldForPayment(
      tx,
      hold,
      now,
      ctx.deps.settings,
      booking.paymentDeadline,
    );
    if (!until) {
      await releaseAndCancel(tx, hold, booking, {
        by: 'system',
        code: 'hold_expired',
        holdReason: 'expired',
        now,
      });
      return { expired: true as const };
    }
    const { method } = payment;
    if (method !== booking.paymentMethod) {
      await tx.orm.public.Booking.where({ id: bookingId }).updateAndCount({
        paymentMethod: method,
      });
    }
    const attempt = await insertAttempt(tx, {
      bookingId,
      operation: 'authorize',
      method,
      amount: booking.total,
      currency: booking.currency,
      providerReference: null,
      paymentToken: payment.token ?? null,
      now,
    });
    return { booking: { ...booking, paymentMethod: method }, attempt };
  });
  if (!started) return;
  if ('expired' in started) {
    ctx.tally.cancelled += 1;
    return;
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
    method: attempt.method,
  };
  let call: () => Promise<PaymentResult>;
  if (attempt.operation === 'capture') {
    call = () => payments.capture({ ...base, amount: attempt.amount, currency: attempt.currency });
  } else if (attempt.operation === 'refund') {
    const booking = await ctx.deps.db.orm.public.Booking.where({ id: attempt.bookingId })
      .select('cancellationCode')
      .first();
    const reason = booking ? refundReason(booking) : 'other';
    call = () =>
      payments.refund({ ...base, amount: attempt.amount, currency: attempt.currency, reason });
  } else {
    call = () => payments.cancelAuthorization(base);
  }
  const result = await callPort(ctx, attempt, call);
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
 * Applies a capture, refund or cancel_authorization answer. paidAmount and refundedAmount move
 * only on a success, by the amount recordedSuccess takes (a refund never past paidAmount), so a
 * capture or refund for another amount is flagged too. When the cancel_authorization of an
 * abandoned action fails, the same transaction makes the authorize unsettled again, and retrieve on
 * its key decides whether the guest paid after all.
 */
export async function settleFollowUp(
  ctx: PayContext,
  attempt: AttemptRow,
  result: PaymentResult,
): Promise<void> {
  const now = ctx.deps.clock.now();
  const settled = await withBookingLocked(
    ctx.deps.db,
    attempt.bookingId,
    async (tx, _h, booking) => {
      const moved =
        result.outcome === 'success' && attempt.operation !== 'cancel_authorization'
          ? recordedSuccess(result, attempt, now)
          : null;
      const patch = moved?.patch ?? patchFor(result, now);
      // An erased guest's booking keeps no provider text.
      if (booking.anonymizedAt)
        Object.assign(patch, { providerResponse: null, errorMessage: null });
      if (!(await casAttempt(tx, attempt, patch))) return null;
      if (result.outcome !== 'success') {
        if (!isFinal(result)) return { end: 'open' as const, abandoned: null };
        const abandoned =
          attempt.operation === 'cancel_authorization'
            ? await reopenAbandonedAuthorize(tx, attempt.bookingId)
            : null;
        return { end: 'failed' as const, abandoned };
      }
      if (moved && attempt.operation === 'capture') {
        await addPaid(tx, attempt.bookingId, moved.amount);
      } else if (moved && attempt.operation === 'refund') {
        const amount = Math.min(moved.amount, booking.paidAmount - booking.refundedAmount);
        await tx.orm.public.Booking.where({ id: attempt.bookingId }).updateAndCount(
          (b, { fns }) => ({
            refundedAmount: fns.raw`${b.refundedAmount} + ${amount}`.returns('pg/int8number@1'),
          }),
        );
      }
      return { end: 'succeeded' as const, abandoned: null };
    },
  );
  if (!settled) return;
  if (settled.end !== 'open') ctx.tally.settled += 1;
  if (settled.end === 'succeeded' && attempt.operation === 'capture') ctx.tally.captured += 1;
  if (settled.end === 'succeeded' && attempt.operation === 'refund') ctx.tally.refunded += 1;
  if (settled.abandoned) await recheckAbandonedAuthorize(ctx, settled.abandoned);
}

/**
 * An abandoned authorize whose cancel failed: a success (the guest finished just in time) is a late
 * success on a cancelled booking and is undone; a decline, or no record, ends it. Anything else (an
 * open action, a failed lookup) leaves it unsettled and moves its requestedAt, so the resolver
 * takes the attempts that waited longest first.
 */
async function recheckAbandonedAuthorize(ctx: PayContext, authorize: AttemptRow): Promise<void> {
  const found = await lookUp(ctx, authorize);
  if (found?.outcome === 'success') {
    return onAuthorized(ctx, authorize.bookingId, authorize, found);
  }
  const ends = found === null || found.outcome === 'declined';
  const now = ctx.deps.clock.now();
  const changed = await withBookingLocked(ctx.deps.db, authorize.bookingId, (tx) =>
    casAttempt(tx, authorize, ends ? { retryable: false } : { requestedAt: now }),
  );
  if (changed && ends) ctx.tally.settled += 1;
}

/**
 * An unsettled or stale capture, refund or cancel_authorization: a success or decline from retrieve
 * settles it; otherwise (no record, or a failed lookup) its key is sent again.
 */
export async function settleOpenFollowUp(ctx: PayContext, attempt: AttemptRow): Promise<void> {
  const found = await lookUp(ctx, attempt);
  if (isSettledRecord(found)) return settleFollowUp(ctx, attempt, found);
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
