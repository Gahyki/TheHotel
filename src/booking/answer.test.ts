import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { answerFor } from './place.ts';
import type { BookingView, PaymentAttemptView } from './types.ts';

const holdExpiresAt = new Date('2028-02-25T01:15:00.000Z');
const settings = { maxPaymentDeclines: 3, paymentAttemptStaleSeconds: 120 };
/** Far enough that the hold's expiry comes first. */
const deadline = new Date('2028-02-25T01:20:00.000Z');

function view(
  status: BookingView['status'],
  attempts: Partial<PaymentAttemptView>[] = [],
  extra = {},
) {
  return {
    id: 'b1',
    status,
    holdExpiresAt: status === 'pending' ? holdExpiresAt : null,
    createdAt: holdExpiresAt,
    cancellation: null,
    payment: {
      declines: attempts.filter((a) => a.status === 'declined').length,
      attempts: attempts.map((a, i) => ({ operation: 'authorize', attemptNo: i + 1, ...a })),
    },
    ...extra,
  } as unknown as BookingView;
}

describe('answerFor', () => {
  it('answers settled bookings from their state', () => {
    for (const status of ['confirmed', 'checked_in', 'checked_out', 'no_show'] as const) {
      expect(answerFor(view(status), settings, deadline).outcome).toBe('confirmed');
    }
    const cancelled = view('cancelled', [], { cancellation: { code: 'inventory_lost' } });
    expect(answerFor(cancelled, settings, deadline)).toMatchObject({
      outcome: 'failed',
      reason: 'inventory_lost',
    });
  });

  it('answers a pending booking from its last authorize attempt', () => {
    const action = { type: 'redirect', url: 'https://pay.example.test/1' } as const;
    expect(
      answerFor(
        view('pending', [{ status: 'declined' }, { status: 'requires_action', action }]),
        settings,
        deadline,
      ),
    ).toEqual(
      expect.objectContaining({
        outcome: 'action_required',
        action,
        holdExpiresAt,
        payBefore: holdExpiresAt,
      }),
    );
    expect(
      answerFor(
        view('pending', [{ status: 'declined', declineCode: 'expired_card' }]),
        settings,
        deadline,
      ),
    ).toMatchObject({
      outcome: 'declined',
      declineCode: 'expired_card',
      attemptsLeft: 2,
      holdExpiresAt,
      payBefore: holdExpiresAt,
    });
    expect(
      answerFor(
        view('pending', [{ status: 'declined', declineCode: 'made_up' }]),
        settings,
        deadline,
      ),
    ).toMatchObject({ declineCode: 'other' });
    expect(answerFor(view('pending', [{ status: 'timed_out' }]), settings, deadline)).toMatchObject(
      {
        outcome: 'pending',
        reason: 'timeout',
      },
    );
    expect(
      answerFor(view('pending', [{ status: 'failed', retryable: true }]), settings, deadline),
    ).toMatchObject({ outcome: 'pending', reason: 'provider_error' });
    for (const status of ['pending', 'succeeded'] as const) {
      expect(() => answerFor(view('pending', [{ status }]), settings, deadline)).toThrow(
        HotelError,
      );
    }
  });

  it('ends payBefore where a send would leave less than paymentAttemptStaleSeconds', () => {
    // The hold was extended up to the paymentDeadline: the last 120 seconds take no new send.
    const near = new Date(holdExpiresAt);
    const lastSend = new Date(near.getTime() - 120_000);
    const action = { type: 'redirect', url: 'https://pay.example.test/1' } as const;
    const answers = [
      { status: 'declined' as const },
      { status: 'timed_out' as const },
      { status: 'failed' as const, retryable: true },
    ].map((attempt) => answerFor(view('pending', [attempt]), settings, near));
    for (const answer of answers) {
      expect(answer).toMatchObject({ holdExpiresAt, payBefore: lastSend });
    }
    expect(
      answerFor(view('pending', [{ status: 'requires_action', action }]), settings, near),
    ).toMatchObject({ outcome: 'action_required', holdExpiresAt, payBefore: holdExpiresAt });
  });
});
