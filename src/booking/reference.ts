import { notImplemented } from '../core/errors.ts';

/**
 * Short, unambiguous confirmation code for guests and email: 10 chars of Crockford base32 (50 bits).
 * The default source is crypto.getRandomValues; tests pass their own. placeBooking draws a new code
 * when the insert hits the unique reference.
 */
export function generateBookingReference(_randomBytes?: (length: number) => Uint8Array): string {
  return notImplemented('generateBookingReference');
}
