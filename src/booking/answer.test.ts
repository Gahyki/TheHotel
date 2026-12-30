import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { answerFor } from './place.ts';
import type { BookingView, PaymentAttemptView } from './types.ts';

const holdExpiresAt = new Date('2028-02-25T01:15:00.000Z');
const settings = { maxPaymentDeclines: 3 };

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
      expect(answerFor(view(status), settings).outcome).toBe('confirmed');
    }
    const cancelled = view('cancelled', [], { cancellation: { code: 'inventory_lost' } });
    expect(answerFor(cancelled, settings)).toMatchObject({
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
      ),
    ).toEqual(expect.objectContaining({ outcome: 'action_required', action, holdExpiresAt }));
    expect(
      answerFor(view('pending', [{ status: 'declined', declineCode: 'expired_card' }]), settings),
    ).toMatchObject({ outcome: 'declined', declineCode: 'expired_card', attemptsLeft: 2 });
    expect(
      answerFor(view('pending', [{ status: 'declined', declineCode: 'made_up' }]), settings),
    ).toMatchObject({ declineCode: 'other' });
    expect(answerFor(view('pending', [{ status: 'timed_out' }]), settings)).toMatchObject({
      outcome: 'pending',
      reason: 'timeout',
    });
    expect(
      answerFor(view('pending', [{ status: 'failed', retryable: true }]), settings),
    ).toMatchObject({ outcome: 'pending', reason: 'provider_error' });
    for (const status of ['pending', 'succeeded'] as const) {
      expect(() => answerFor(view('pending', [{ status }]), settings)).toThrow(HotelError);
    }
  });
});
