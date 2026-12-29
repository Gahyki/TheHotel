import type { ErrorCode } from '../core/errors.ts';
import { notImplemented } from '../core/errors.ts';
import type { Locale } from '../core/types.ts';

/** Guest-facing message for an error code. Every code has a message in every locale. */
export function errorMessage(_code: ErrorCode, _locale: Locale): string {
  return notImplemented('errorMessage');
}

/** The full table for one locale, for consumers that ship messages to the browser. */
export function errorMessages(_locale: Locale): Record<ErrorCode, string> {
  return notImplemented('errorMessages');
}
