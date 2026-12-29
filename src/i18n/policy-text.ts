import { notImplemented } from '../core/errors.ts';
import type { Locale, PolicySnapshot } from '../core/types.ts';

/**
 * The exact cancellation policy text shown at review and confirmation and stored on the booking.
 * States deadlines as Asia/Tokyo (JST) date and time.
 */
export function renderPolicyText(_snapshot: PolicySnapshot, _locale: Locale): string {
  return notImplemented('renderPolicyText');
}
