import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { BOOKING_STATUSES } from '../core/types.ts';
import { assertTransition, BOOKING_TRANSITIONS, canTransition } from './state.ts';

describe('booking transitions', () => {
  it('follows pending -> confirmed -> checked_in -> checked_out, with cancelled and no_show final', () => {
    expect(BOOKING_TRANSITIONS).toEqual({
      pending: ['confirmed', 'cancelled'],
      confirmed: ['cancelled', 'checked_in', 'no_show'],
      checked_in: ['checked_out'],
      cancelled: [],
      no_show: [],
      checked_out: [],
    });
    for (const from of BOOKING_STATUSES) {
      for (const to of BOOKING_STATUSES) {
        expect(canTransition(from, to)).toBe(BOOKING_TRANSITIONS[from].includes(to));
      }
    }
  });

  it('throws BOOKING_STATE_INVALID for a move the table does not allow', () => {
    expect(() => assertTransition('pending', 'confirmed')).not.toThrow();
    let error: unknown;
    try {
      assertTransition('cancelled', 'confirmed');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(HotelError);
    expect(error).toMatchObject({
      code: 'BOOKING_STATE_INVALID',
      details: { from: 'cancelled', to: 'confirmed' },
    });
  });
});
