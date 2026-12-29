import type { ErrorCode } from '../core/errors.ts';
import { DEFAULT_LOCALE, type Locale } from '../core/types.ts';
import type { DeclineCode } from '../payments/port.ts';
import * as en from './messages/en.ts';
import * as ja from './messages/ja.ts';
import * as ko from './messages/ko.ts';
import * as zhCN from './messages/zh-CN.ts';
import * as zhTW from './messages/zh-TW.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

interface Catalog {
  errors: Record<ErrorCode, string>;
  declines: Record<DeclineCode, string>;
}

const CATALOGS: Record<Locale, Catalog> = { en, ja, 'zh-CN': zhCN, 'zh-TW': zhTW, ko };

// Codes and locales can arrive from JSON at runtime, so unknown ones fall back instead of failing.
function catalog(locale: Locale): Catalog {
  return Object.hasOwn(CATALOGS, locale) ? CATALOGS[locale] : CATALOGS[DEFAULT_LOCALE];
}

/** Guest-facing message for an error code. Every code has a message in every locale. */
export function errorMessage(code: ErrorCode, locale: Locale): string {
  const { errors } = catalog(locale);
  return Object.hasOwn(errors, code) ? errors[code] : errors.INTERNAL;
}

/** The full table for one locale, for consumers that ship messages to the browser. */
export function errorMessages(locale: Locale): Record<ErrorCode, string> {
  return { ...catalog(locale).errors };
}

/** Guest-facing reason for a declined payment, for every DeclineCode in every locale. */
export function declineMessage(code: DeclineCode, locale: Locale): string {
  const { declines } = catalog(locale);
  return Object.hasOwn(declines, code) ? declines[code] : declines.other;
}
