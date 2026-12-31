import type { VerifiedAdmin } from '../admin/types.ts';
import { evaluateCancellation } from '../cancellation/policy.ts';
import type { CancellationEvaluation } from '../cancellation/types.ts';
import type { HotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { BookingStatus, IsoDate, PolicySnapshot } from '../core/types.ts';
import { compareIsoDates, todayInZone } from '../dates/calendar.ts';
import type { HotelTx } from '../db/client.ts';
import { enqueueBookingMessage } from '../outbox/enqueue.ts';
import type { PaymentResult } from '../payments/port.ts';
import { type AttemptRow, hasActivePayment, insertAttempt, listAttempts } from './attempts.ts';
import { parseCancelReason } from './inputs.ts';
import {
  type BookingRow,
  releaseAndCancel,
  setBookingStatus,
  withBookingLocked,
} from './records.ts';
import { normalizeBookingReference } from './reference.ts';
import { newTally, sendFollowUp } from './settle.ts';
import { assertTransition } from './state.ts';
import type { BookingView, CancelBookingInput, CancelBookingResult, PaymentDeps } from './types.ts';
import { loadBookingView } from './view.ts';

function notFound(bookingId: string): HotelError {
  return new HotelError('BOOKING_NOT_FOUND', 'Booking not found', { bookingId });
}

/** Server-side; holds the guest's contact details. Public routes return toPublicBookingView(view). Throws BOOKING_NOT_FOUND. */
export async function getBooking(deps: HotelDeps, bookingId: string): Promise<BookingView> {
  const view = await loadBookingView(deps.db, { id: bookingId });
  if (!view) throw notFound(bookingId);
  return view;
}

export async function findBookingByReference(
  deps: HotelDeps,
  reference: string,
): Promise<BookingView | null> {
  const normalized = normalizeBookingReference(reference);
  return normalized ? loadBookingView(deps.db, { reference: normalized }) : null;
}

function evaluate(booking: BookingRow, at: Date): CancellationEvaluation {
  return evaluateCancellation(booking.policySnapshot as unknown as PolicySnapshot, {
    at,
    total: booking.total,
    paid: booking.paidAmount - booking.refundedAmount,
  });
}

/** What cancelling now would cost, from the stored snapshot (its check-in instant). */
export async function previewCancellation(
  deps: HotelDeps,
  bookingId: string,
): Promise<CancellationEvaluation> {
  const booking = await deps.db.orm.public.Booking.where({ id: bookingId }).first();
  if (!booking) throw notFound(bookingId);
  assertTransition(booking.status, 'cancelled');
  return evaluate(booking, deps.clock.now());
}

/** The payment money goes back to: the capture's, else a charge-on-authorize. */
function chargedReference(attempts: readonly AttemptRow[]): string | null {
  const succeeded = (operation: AttemptRow['operation']) =>
    attempts.find((a) => a.operation === operation && a.status === 'succeeded');
  return (
    succeeded('capture')?.providerReference ?? succeeded('authorize')?.providerReference ?? null
  );
}

/** The refund owed, or the cancel_authorization an uncaptured authorization needs, as a pending attempt. */
async function writeMoneyBack(
  tx: HotelTx,
  booking: BookingRow,
  evaluation: CancellationEvaluation,
  now: Date,
): Promise<AttemptRow | null> {
  const attempts = await listAttempts(tx, booking.id);
  const base = {
    bookingId: booking.id,
    method: booking.paymentMethod,
    currency: booking.currency,
    now,
  };
  if (booking.paidAmount > 0) {
    if (evaluation.refund <= 0) return null;
    return insertAttempt(tx, {
      ...base,
      operation: 'refund',
      amount: evaluation.refund,
      providerReference: chargedReference(attempts),
    });
  }
  const authorized = attempts.find((a) => a.operation === 'authorize' && a.status === 'succeeded');
  if (!authorized) return null;
  return insertAttempt(tx, {
    ...base,
    operation: 'cancel_authorization',
    amount: authorized.amount,
    providerReference: authorized.providerReference,
  });
}

/**
 * Staff cancellation. Throws PAYMENT_IN_PROGRESS while an attempt of the booking is open or
 * unsettled, BOOKING_STATE_INVALID from other states. One transaction (Hold, then InventoryDay
 * locks): status cancelled (actor admin, code staff_cancelled, reason as staff's note), the stored
 * policy evaluated at clock.now(), nights released, a 'pending'
 * refund attempt (key paymentIdempotencyKey(id, 'refund', n), amount evaluation.refund) when
 * money is owed back, or a 'pending' cancel_authorization when an authorization was never captured,
 * and the cancellation email queued for a booking that was confirmed (none for a pending one, as
 * for every pending booking that ends, and none once the guest was erased; their booking also keeps
 * no note). Then the port call; its result settles the attempt, and
 * refundedAmount moves only on success. A timeout, retryable error or rejected call (recorded as
 * adapter_rejected) is left to resolvePendingPayments; a non-retryable error stays visible on the
 * booking's attempts. Throws VALIDATION_FAILED for a reason over 1,000 characters or not storable.
 */
export async function cancelBooking(
  deps: PaymentDeps,
  input: CancelBookingInput,
): Promise<CancelBookingResult> {
  const reason = parseCancelReason(input.reason);
  const now = deps.clock.now();
  const { bookingId } = input;
  const done = await withBookingLocked(deps.db, bookingId, async (tx, hold, booking) => {
    assertTransition(booking.status, 'cancelled');
    if (await hasActivePayment(tx, bookingId)) {
      throw new HotelError('PAYMENT_IN_PROGRESS', 'A payment for this booking is in progress', {
        bookingId,
      });
    }
    const evaluation = evaluate(booking, now);
    await releaseAndCancel(tx, hold, booking, {
      by: 'admin',
      code: 'staff_cancelled',
      // An erased guest's booking keeps no new free text.
      reason: booking.anonymizedAt ? null : reason,
      fee: evaluation.fee,
      holdReason: 'admin',
      now,
    });
    const moneyBack = await writeMoneyBack(tx, booking, evaluation, now);
    // A pending booking was never confirmed to the guest, so nothing is cancelled for them either.
    if (booking.status !== 'pending') {
      await enqueueBookingMessage(
        tx,
        { kind: 'booking_cancellation', bookingId, now },
        deps.settings,
      );
    }
    return { evaluation, moneyBack };
  });
  let refund: PaymentResult | null = null;
  if (done.moneyBack) {
    const ctx = {
      deps,
      guest: null,
      clientIp: null,
      tally: newTally(),
      rejections: 'record' as const,
    };
    refund = await sendFollowUp(ctx, done.moneyBack);
  }
  return { booking: await getBooking(deps, bookingId), evaluation: done.evaluation, refund };
}

async function moveBooking(
  deps: HotelDeps,
  bookingId: string,
  to: BookingStatus,
  stamp: 'checkedInAt' | 'checkedOutAt' | 'noShowAt',
): Promise<BookingView> {
  const now = deps.clock.now();
  await withBookingLocked(deps.db, bookingId, async (tx, _hold, booking) => {
    assertTransition(booking.status, to);
    // The day in the property's zone, as the booking's policy snapshot recorded it.
    const { timezone } = booking.policySnapshot as unknown as PolicySnapshot;
    const today = todayInZone(now, timezone);
    const sinceCheckIn = compareIsoDates(today, booking.checkIn as IsoDate);
    // a no-show cannot be undone, so it waits until the arrival day is over
    if ((to === 'checked_in' && sinceCheckIn < 0) || (to === 'no_show' && sinceCheckIn <= 0)) {
      throw new HotelError('BOOKING_STATE_INVALID', 'Too early for this change', {
        from: booking.status,
        to,
        checkIn: booking.checkIn,
        today,
      });
    }
    await setBookingStatus(tx, booking, to, { [stamp]: now });
  });
  return getBooking(deps, bookingId);
}

/** From the check-in date (in the property's time zone) onward. */
export async function checkInBooking(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
  bookingId: string,
): Promise<BookingView> {
  return moveBooking(deps, bookingId, 'checked_in', 'checkedInAt');
}

/**
 * Any time after check-in. Every night stays allocated, so an early check-out does not put the
 * later nights back on sale (staff cancel a stay to do that).
 */
export async function checkOutBooking(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
  bookingId: string,
): Promise<BookingView> {
  return moveBooking(deps, bookingId, 'checked_out', 'checkedOutAt');
}

/**
 * Allowed from the day after the check-in date (in the property's time zone). The rooms are not
 * released (no_show is final, so no later step frees them) and nothing is refunded.
 */
export async function markNoShow(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
  bookingId: string,
): Promise<BookingView> {
  return moveBooking(deps, bookingId, 'no_show', 'noShowAt');
}
