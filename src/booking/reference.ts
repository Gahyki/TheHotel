import { notImplemented } from '../core/errors.ts';

/** Short, unambiguous confirmation code for guests and email (e.g. 10 chars of Crockford base32). */
export function generateBookingReference(_random?: () => number): string {
  return notImplemented('generateBookingReference');
}
