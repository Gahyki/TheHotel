// Browser-safe entry: everything reachable from here imports no database code, no node: modules
// and no driver (client.test.ts walks the import graph). Use it from client components.
export {
  ERROR_CODES,
  type ErrorCode,
  type FieldIssue,
  HotelError,
  type HotelErrorDetails,
  isHotelError,
} from '../core/errors.ts';
export {
  DEFAULT_LOCALE,
  type IsoDate,
  LOCALES,
  type Locale,
  type LocalizedText,
  type NameScript,
  TIER_KINDS,
  type TierKind,
} from '../core/types.ts';
export {
  formatHotelDate,
  formatHotelDateTime,
  formatHotelTime,
  formatYen,
  tierKindLabel,
} from '../i18n/format.ts';
export { isLocale, localize, negotiateLocale } from '../i18n/locale.ts';
export { declineMessage, errorMessage, errorMessages } from '../i18n/messages.ts';
export type { DeclineCode } from '../payments/port.ts';
export type { GuestInput, ValidGuest } from '../profiles/types.ts';
export {
  detectNameScript,
  normalizeEmail,
  normalizePhone,
  validateGuestInput,
} from '../profiles/validation.ts';
