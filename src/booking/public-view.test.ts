import { expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import { toPublicBookingView } from './public-view.ts';
import type { BookingView } from './types.ts';

const d = (value: string) => value as IsoDate;

it('drops contact details, special requests, the profile id and payment attempts', () => {
  const view = {
    id: 'b1',
    reference: 'ABCDE12345',
    status: 'confirmed',
    guestProfileId: 'p1',
    guest: {
      givenName: '민준',
      familyName: '김',
      givenNameLatin: 'Minjun',
      familyNameLatin: 'Kim',
      email: 'kim@example.com',
      phoneE164: '+821012345678',
    },
    specialRequests: 'Arriving late',
    stay: { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
    payment: {
      method: 'kakao_pay',
      paidYen: 66_000,
      refundedYen: 0,
      declines: 0,
      attempts: [{ operation: 'authorize', attemptNo: 1 }],
    },
  } as unknown as BookingView;
  const shown = toPublicBookingView(view);
  const text = JSON.stringify(shown);
  for (const secret of ['kim@example.com', '+821012345678', 'Arriving late', 'p1', 'attempts']) {
    expect(text).not.toContain(secret);
  }
  expect(shown.guest).toEqual({
    givenName: '민준',
    familyName: '김',
    givenNameLatin: 'Minjun',
    familyNameLatin: 'Kim',
  });
  expect(shown.payment).toEqual({
    method: 'kakao_pay',
    paidYen: 66_000,
    refundedYen: 0,
    declines: 0,
  });
  expect(shown.reference).toBe('ABCDE12345');
});
