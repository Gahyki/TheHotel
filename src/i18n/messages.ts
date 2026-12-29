import type { ErrorCode } from '../core/errors.ts';
import { notImplemented } from '../core/errors.ts';
import type { Locale } from '../core/types.ts';
import type { DeclineCode } from '../payments/port.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

/** Guest-facing message for an error code. Every code has a message in every locale. */
export function errorMessage(_code: ErrorCode, _locale: Locale): string {
  return notImplemented('errorMessage');
}

/** The full table for one locale, for consumers that ship messages to the browser. */
export function errorMessages(_locale: Locale): Record<ErrorCode, string> {
  return notImplemented('errorMessages');
}

/** Guest-facing reason for a declined payment, for every DeclineCode in every locale. */
export function declineMessage(_code: DeclineCode, _locale: Locale): string {
  return notImplemented('declineMessage');
}
