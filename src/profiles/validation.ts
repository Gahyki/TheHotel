import { notImplemented } from '../core/errors.ts';
import type { NameScript } from '../core/types.ts';
import type { GuestInput, ValidGuest } from './types.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

/** Throws VALIDATION_FAILED with one issue per bad field (NAME_INVALID, NAME_ROMANIZATION_REQUIRED, EMAIL_INVALID, PHONE_INVALID). */
export function validateGuestInput(_input: GuestInput): ValidGuest {
  return notImplemented('validateGuestInput');
}

export function detectNameScript(_name: string): NameScript {
  return notImplemented('detectNameScript');
}

export function normalizeEmail(_email: string): string {
  return notImplemented('normalizeEmail');
}

/** E.164 via libphonenumber-js; supports +81, +82, +86, +886 and every other country code. Throws PHONE_INVALID. */
export function normalizePhone(
  _input: string,
  _defaultCountry?: string | null,
): { e164: string; country: string } {
  return notImplemented('normalizePhone');
}
