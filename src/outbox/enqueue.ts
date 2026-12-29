import { notImplemented } from '../core/errors.ts';
import type { HotelTx } from '../db/client.ts';
import type { MessageKind } from './types.ts';

/**
 * Inside the booking transaction. Builds the BookingMessagePayload in the booking's locale (names,
 * address, price lines with fee names, policy text). Idempotent: dedupeKey `${kind}:${bookingId}`.
 * Skips bookings with no guest email.
 */
export async function enqueueBookingMessage(
  _tx: HotelTx,
  _input: { kind: MessageKind; bookingId: string; now: Date },
): Promise<void> {
  return notImplemented('enqueueBookingMessage');
}
