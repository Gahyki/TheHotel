import { and, or } from '@prisma/orm-postgres/orm-client';
import { type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { IsoDate } from '../core/types.ts';
import type { HotelTx } from '../db/client.ts';
import { sqlStateOf, UNIQUE_VIOLATION, violatesConstraint } from '../db/errors.ts';
import { toJsonColumn } from '../db/json.ts';
import { runTransaction } from '../db/tx.ts';
import { renderPolicyText } from '../i18n/policy-text.ts';
import {
  extendHoldForPayment,
  type HoldRow,
  lockHold,
  releaseHoldRooms,
} from '../inventory/hold-rows.ts';
import { holdPolicy, loadOffer } from '../inventory/hold-view.ts';
import {
  DECLINE_CODES,
  type DeclineCode,
  PAYMENT_METHODS,
  PAYMENT_TOKEN_MAX_LENGTH,
  type PaymentMethod,
  type ProviderReturn,
} from '../payments/port.ts';
import { quoteRatePlan } from '../pricing/load.ts';
import { ensureProfileForBooking } from '../profiles/store.ts';
import type { ValidGuest } from '../profiles/types.ts';
import { validateGuestInput } from '../profiles/validation.ts';
import { isStorableText } from '../search/views.ts';
import { type AttemptRow, casAttempt, insertAttempt, lastAttempt } from './attempts.ts';
import { type BookingRow, loadBookingRow, withBookingLocked } from './records.ts';
import { generateBookingReference } from './reference.ts';
import {
  newTally,
  type PayContext,
  sendAuthorize,
  settleOpenAuthorize,
  settleOpenFollowUp,
  startNewAttempt,
} from './settle.ts';
import type {
  BookingView,
  PaymentDeps,
  PaymentInput,
  PlaceBookingInput,
  PlaceBookingResult,
  ResolveOptions,
  ResolveResult,
  RetryPaymentInput,
} from './types.ts';
import { loadBookingView } from './view.ts';

/** A known method, and a token of at most PAYMENT_TOKEN_MAX_LENGTH characters Postgres stores. */
function parsePayment(payment: PaymentInput | undefined): {
  method: PaymentMethod;
  token: string | null;
} {
  const issues: FieldIssue[] = [];
  if (!(PAYMENT_METHODS as readonly unknown[]).includes(payment?.method)) {
    issues.push({ path: 'payment.method', code: 'VALIDATION_FAILED' });
  }
  const token = payment?.token ?? null;
  const storable =
    typeof token === 'string' &&
    [...token].length <= PAYMENT_TOKEN_MAX_LENGTH &&
    isStorableText(token);
  if (token !== null && !storable) {
    issues.push({ path: 'payment.token', code: 'VALIDATION_FAILED' });
  }
  if (issues.length > 0) throw validationError(issues);
  return { method: payment?.method as PaymentMethod, token };
}

function parseProviderReturn(value: unknown): ProviderReturn | null {
  if (value === undefined || value === null) return null;
  const valid =
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string');
  if (!valid) throw validationError([{ path: 'providerReturn', code: 'VALIDATION_FAILED' }]);
  return value as ProviderReturn;
}

/** The answer a booking's state gives: settled, waiting for the guest, declined or unsettled. */
export function answerFor(
  view: BookingView,
  settings: Pick<HotelSettings, 'maxPaymentDeclines'>,
): PlaceBookingResult {
  if (view.status === 'cancelled') {
    if (!view.cancellation) throw new Error(`cancelled booking ${view.id} has no cancellation`);
    return { outcome: 'failed', booking: view, reason: view.cancellation.code };
  }
  if (view.status !== 'pending') return { outcome: 'confirmed', booking: view };
  const last = view.payment.attempts.filter((a) => a.operation === 'authorize').at(-1);
  const { holdExpiresAt } = view;
  if (!holdExpiresAt) throw new Error(`pending booking ${view.id} has no hold expiry`);
  if (last?.status === 'requires_action' && last.action) {
    return { outcome: 'action_required', booking: view, action: last.action, holdExpiresAt };
  }
  if (last?.status === 'declined') {
    const declineCode = (DECLINE_CODES as readonly string[]).includes(last.declineCode ?? '')
      ? (last.declineCode as DeclineCode)
      : 'other';
    const attemptsLeft = Math.max(0, settings.maxPaymentDeclines - view.payment.declines);
    return { outcome: 'declined', booking: view, declineCode, attemptsLeft, holdExpiresAt };
  }
  if (last?.status === 'timed_out') {
    return { outcome: 'pending', booking: view, reason: 'timeout', holdExpiresAt };
  }
  if (last?.status === 'failed' && last.retryable) {
    return { outcome: 'pending', booking: view, reason: 'provider_error', holdExpiresAt };
  }
  throw new HotelError('PAYMENT_IN_PROGRESS', 'A payment for this booking is in progress', {
    bookingId: view.id,
  });
}

async function answer(deps: PaymentDeps, bookingId: string): Promise<PlaceBookingResult> {
  const view = await loadBookingView(deps.db, { id: bookingId });
  if (!view) throw new HotelError('BOOKING_NOT_FOUND', 'Booking not found', { bookingId });
  return answerFor(view, deps.settings);
}

/** Runs `create` in a savepoint with a fresh reference until it does not collide (five draws). */
async function insertBooking(
  tx: HotelTx,
  create: (inner: HotelTx, reference: string) => Promise<BookingRow>,
): Promise<BookingRow> {
  for (let draw = 1; ; draw++) {
    const reference = generateBookingReference();
    try {
      return await tx.transaction((inner) => create(inner, reference));
    } catch (error) {
      const collision =
        sqlStateOf(error) === UNIQUE_VIOLATION &&
        violatesConstraint(error, 'Booking_reference_key');
      if (!collision || draw >= 5) throw error;
    }
  }
}

/**
 * Transaction 1 of placeBooking for a hold without a booking: the pending booking and attempt 1.
 * When the price moved, the hold can never be booked: it is released instead (rooms and the
 * client's hold slot back) and the new total returned.
 */
async function openBooking(
  deps: PaymentDeps,
  tx: HotelTx,
  hold: HoldRow,
  guest: ValidGuest,
  payment: { method: PaymentMethod; token: string | null },
  now: Date,
): Promise<
  { booking: BookingRow; attempt: AttemptRow } | { priceChanged: Record<string, number> }
> {
  if (hold.status !== 'active' || hold.expiresAt <= now) {
    const expired = hold.status === 'active' || hold.releaseReason === 'expired';
    throw new HotelError(
      expired ? 'HOLD_EXPIRED' : 'HOLD_NOT_ACTIVE',
      'The hold is no longer active',
      {
        holdId: hold.id,
      },
    );
  }
  const stay = { checkIn: hold.checkIn as IsoDate, checkOut: hold.checkOut as IsoDate };
  const occupancy = { adults: hold.adults, children: hold.children, rooms: hold.rooms };
  const offer = await loadOffer(tx, hold.ratePlanId);
  if (!offer) throw new HotelError('RATE_PLAN_NOT_FOUND', 'Rate plan not found');
  const quote = await quoteRatePlan(tx, { ratePlanId: hold.ratePlanId, stay, occupancy });
  if (quote.totalYen !== hold.quotedTotalYen) {
    await releaseHoldRooms(tx, hold, 'expired', now);
    return { priceChanged: { quotedTotalYen: hold.quotedTotalYen, totalYen: quote.totalYen } };
  }
  const policy = holdPolicy(hold, offer);
  const profile = await ensureProfileForBooking(tx, guest);
  const booking = await insertBooking(tx, (inner, reference) =>
    inner.orm.public.Booking.create({
      reference,
      propertyId: hold.propertyId,
      roomTypeId: hold.roomTypeId,
      ratePlanId: hold.ratePlanId,
      holdId: hold.id,
      guestProfileId: profile.id,
      status: 'pending',
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      checkInAt: new Date(policy.checkInAt),
      nights: quote.nights,
      rooms: hold.rooms,
      adults: hold.adults,
      children: hold.children,
      locale: guest.locale,
      guestGivenName: guest.givenName,
      guestFamilyName: guest.familyName,
      guestGivenNameLatin: guest.givenNameLatin,
      guestFamilyNameLatin: guest.familyNameLatin,
      guestEmail: guest.email,
      guestPhoneE164: guest.phoneE164,
      specialRequests: guest.specialRequests,
      marketingEmailConsent: guest.marketingEmailConsent,
      roomSubtotalYen: quote.roomSubtotalYen,
      feesYen: quote.feesYen,
      taxYen: quote.taxYen,
      totalYen: quote.totalYen,
      priceBreakdown: toJsonColumn(quote),
      policyText: renderPolicyText(policy, guest.locale),
      policyLocale: guest.locale,
      policySnapshot: toJsonColumn(policy),
      paymentMethod: payment.method,
    }),
  );
  const attempt = await insertAttempt(tx, {
    bookingId: booking.id,
    operation: 'authorize',
    method: payment.method,
    amountYen: quote.totalYen,
    providerReference: null,
    paymentToken: payment.token,
    now,
  });
  if (!(await extendHoldForPayment(tx, hold, now, deps.settings.paymentGraceSeconds))) {
    throw new HotelError('HOLD_EXPIRED', 'The hold lost its rooms', { holdId: hold.id });
  }
  return { booking, attempt };
}

/**
 * hold -> payment -> confirm, as in docs/architecture.md "Bookings and payments". Validates the guest
 * and requires acceptTerms. Transaction 1 locks the Hold row (FOR NO KEY UPDATE) first: a hold that
 * already has a booking makes this call act as retryPayment for it without `payment`, before any
 * other check, so a resent request gets the booking's answer and never starts another attempt.
 * Otherwise the hold must be active and unexpired, and a re-quote that moved the total refuses with
 * PRICE_CHANGED and releases the hold (reason expired), since it can never be booked at the price
 * it showed. It writes the pending Booking (reference drawn again on collision), creates the guest
 * profile if missing (never overwrites one), stores the hold's policy snapshot (the one the guest
 * reviewed) and its text in the guest's language, writes attempt 1 as 'pending' and extends
 * the hold to at least now + paymentGraceSeconds.
 * Then authorize outside any transaction with key paymentIdempotencyKey(bookingId, 'authorize', n).
 * success: confirm (conversion protocol, profile refresh, confirmation email), then capture unless
 * the authorize reported 'captured'. action_required: booking pending, hold kept.
 * declined: hold kept; the declined attempt after settings.maxPaymentDeclines - 1 cancels the
 * booking (attempts_exhausted) and releases the hold. timeout / retryable error: booking pending,
 * hold kept. Non-retryable error: the booking is cancelled (provider_error) and the hold released.
 * Attempt status changes are compare-and-set (`WHERE status = <expected>`): one settler wins.
 * Throws PAYMENT_IN_PROGRESS while an attempt is 'pending' and younger than paymentAttemptStaleSeconds.
 */
export async function placeBooking(
  deps: PaymentDeps,
  input: PlaceBookingInput,
): Promise<PlaceBookingResult> {
  if (input.acceptTerms !== true) {
    throw validationError(
      [{ path: 'acceptTerms', code: 'VALIDATION_FAILED' }],
      'Terms not accepted',
    );
  }
  const guest = validateGuestInput(input.guest);
  const payment = parsePayment(input.payment);
  const now = deps.clock.now();
  const opened = await runTransaction(deps.db, async (tx) => {
    const hold = await lockHold(tx, input.holdId);
    if (!hold) throw new HotelError('HOLD_NOT_FOUND', 'Hold not found', { holdId: input.holdId });
    const existing = await tx.orm.public.Booking.where({ holdId: hold.id }).select('id').first();
    if (existing) return { existingId: existing.id };
    return openBooking(deps, tx, hold, guest, payment, now);
  });
  if ('existingId' in opened) {
    return retryPayment(deps, { bookingId: opened.existingId, clientIp: input.clientIp });
  }
  if ('priceChanged' in opened) {
    throw new HotelError(
      'PRICE_CHANGED',
      'The price changed since the hold was made',
      opened.priceChanged,
    );
  }
  const ctx: PayContext = { deps, guest, clientIp: input.clientIp ?? null, tally: newTally() };
  await sendAuthorize(ctx, opened.booking, opened.attempt);
  return answer(deps, opened.booking.id);
}

/** The declined attempt's token again: a resent request, not a new try (tokenless can't tell). */
function replays(payment: PaymentInput, declined: AttemptRow): boolean {
  return payment.token != null && payment.token === declined.paymentToken;
}

/** Null when another settler moved the attempt first; the booking's state then answers. */
async function storeProviderReturn(
  deps: PaymentDeps,
  attempt: AttemptRow,
  providerReturn: ProviderReturn,
): Promise<AttemptRow | null> {
  const stored = await withBookingLocked(deps.db, attempt.bookingId, (tx) =>
    casAttempt(tx, attempt, { providerReturn }),
  );
  return stored ? { ...attempt, providerReturn: toJsonColumn(providerReturn) } : null;
}

/**
 * Idempotent for settled bookings: a confirmed booking (or one past it: checked_in, checked_out,
 * no_show) answers { outcome: 'confirmed' } and a cancelled one { outcome: 'failed', reason: its
 * cancellation code }, with no port call. For a pending booking: a 'pending' last attempt younger
 * than paymentAttemptStaleSeconds throws PAYMENT_IN_PROGRESS. A 'requires_action' attempt first
 * stores input.providerReturn on it (compare-and-set, when given; if another settler moved the
 * attempt first, the booking's state answers), then asks retrieve() with the
 * attempt's providerReference, method, amount and stored providerReturn: still action_required
 * returns the action again while the hold is unexpired, and ends the attempt as the resolver does
 * once it has expired. A stale 'pending', 'timed_out' or retryable 'failed' attempt is looked up
 * with retrieve(), then resent with the same key, method, amount and token; input.payment is
 * ignored. A declined last attempt starts attempt n+1 with a new key, input.payment's method and
 * token, only when input.payment is given and its token is not the one that attempt was sent with
 * (that request is a replay); otherwise the decline is the answer. When the hold has lost its rooms
 * the booking is cancelled (hold_expired) and the answer is 'failed'. Every authorize call extends
 * the hold as in placeBooking.
 */
export async function retryPayment(
  deps: PaymentDeps,
  input: RetryPaymentInput,
): Promise<PlaceBookingResult> {
  const booking = await loadBookingRow(deps.db, input.bookingId);
  if (!booking) {
    throw new HotelError('BOOKING_NOT_FOUND', 'Booking not found', { bookingId: input.bookingId });
  }
  if (booking.status !== 'pending') return answer(deps, booking.id);
  const providerReturn = parseProviderReturn(input.providerReturn);
  const payment = input.payment ? parsePayment(input.payment) : null;
  const ctx: PayContext = {
    deps,
    guest: null,
    clientIp: input.clientIp ?? null,
    tally: newTally(),
  };
  const last = await lastAttempt(deps.db, booking.id, 'authorize');
  if (!last) throw new Error(`pending booking ${booking.id} has no authorize attempt`);
  const age = deps.clock.now().getTime() - last.requestedAt.getTime();
  if (last.status === 'pending' && age < deps.settings.paymentAttemptStaleSeconds * 1000) {
    throw new HotelError('PAYMENT_IN_PROGRESS', 'A payment for this booking is in progress', {
      bookingId: booking.id,
    });
  }
  if (last.status === 'requires_action') {
    const attempt = providerReturn ? await storeProviderReturn(deps, last, providerReturn) : last;
    if (attempt) await settleOpenAuthorize(ctx, attempt);
  } else if (last.status === 'pending' || last.status === 'timed_out' || last.retryable) {
    await settleOpenAuthorize(ctx, last);
  } else if (last.status === 'declined' && payment && !replays(payment, last)) {
    await startNewAttempt(ctx, booking.id, payment);
  }
  return answer(deps, booking.id);
}

/** Best effort: moves an attempt whose settling threw behind the others (its requestedAt). */
async function deferAttempt(deps: PaymentDeps, attempt: AttemptRow): Promise<void> {
  try {
    await withBookingLocked(deps.db, attempt.bookingId, (tx) =>
      casAttempt(tx, attempt, { requestedAt: deps.clock.now() }),
    );
  } catch {
    // It keeps its place; the next run tries it again.
  }
}

/**
 * Background settlement of every unsettled attempt and every open one older than
 * paymentAttemptStaleSeconds: authorizations of pending bookings,
 * captures of confirmed bookings, refunds and cancel_authorizations of cancelled bookings. Each is
 * looked up with retrieve() (with the attempt's providerReference, method, amount and stored
 * providerReturn), then resent with the same key. A late authorize success confirms through the
 * conversion protocol (re-allocating released nights when they are still free) or, when the rooms
 * are gone, cancels the booking with reason inventory_lost and undoes the payment
 * (cancel_authorization, or refund when captured).
 * Abandoned action: a 'requires_action' authorize whose hold has expired and that retrieve still
 * reports as action_required ends in one transaction (Hold, then days): the attempt becomes
 * 'failed' (errorCode 'action_expired', not retryable), the booking is cancelled (actor system,
 * code hold_expired), the hold and its nights are released, and a 'pending' cancel_authorization
 * for the attempt's providerReference is written; then cancelAuthorization expires the provider
 * session. When that cancel does not succeed, the authorize becomes unsettled again until retrieve
 * on its key gives a final answer: a success is a late success on a cancelled booking and is undone
 * (refund when captured, a new cancel_authorization otherwise).
 * refundedYen and paidYen change only on a success. `bookingId` limits it to one booking. An
 * attempt whose settling throws (an adapter that rejects, a bug) is counted in `failed`, moves
 * behind the others (requestedAt) and is reported to options.onError, and the others still run.
 */
export async function resolvePendingPayments(
  deps: PaymentDeps,
  options: ResolveOptions = {},
): Promise<ResolveResult> {
  const { bookingId } = options;
  const now = deps.clock.now();
  const staleBefore = new Date(now.getTime() - deps.settings.paymentAttemptStaleSeconds * 1000);
  const attempts = await deps.db.orm.public.PaymentAttempt.where((a) =>
    or(
      and(a.status.in(['pending', 'requires_action']), a.requestedAt.lte(staleBefore)),
      a.status.eq('timed_out'),
      and(a.status.eq('failed'), a.retryable.eq(true)),
    ),
  )
    .with((q) => bookingId !== undefined && q.where({ bookingId }))
    .orderBy((a) => a.requestedAt.asc())
    .limit(options.limit ?? 50)
    .all();
  const ctx: PayContext = { deps, guest: null, clientIp: null, tally: newTally() };
  for (const attempt of attempts) {
    try {
      if (attempt.operation === 'authorize') await settleOpenAuthorize(ctx, attempt);
      else await settleOpenFollowUp(ctx, attempt);
    } catch (error) {
      ctx.tally.failed += 1;
      await deferAttempt(deps, attempt);
      const { bookingId, operation, attemptNo } = attempt;
      try {
        options.onError?.(error, { bookingId, operation, attemptNo });
      } catch {
        // The report hook must not stop the other attempts.
      }
    }
  }
  return ctx.tally;
}
