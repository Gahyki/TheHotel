import { HotelError } from '../core/errors.ts';
import type { BookingStatus } from '../core/types.ts';

export const BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['cancelled', 'checked_in', 'no_show'],
  checked_in: ['checked_out'],
  cancelled: [],
  no_show: [],
  checked_out: [],
};

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return BOOKING_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: BookingStatus, to: BookingStatus): void {
  if (!canTransition(from, to)) {
    throw new HotelError('BOOKING_STATE_INVALID', `Cannot move a ${from} booking to ${to}`, {
      from,
      to,
    });
  }
}
