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
export { isCurrencyCode, isMoney, minorUnitDigits, toDecimalString } from '../core/money.ts';
export {
  type CurrencyCode,
  DEFAULT_GUEST_NAME_RULES,
  type GuestNameRules,
  type IsoDate,
  type Locale,
  type LocalizedText,
  type Money,
  type NameScript,
  type PostalAddress,
  type PropertyAddress,
  TIER_KINDS,
  type TierKind,
  type TimeZone,
} from '../core/types.ts';
export {
  BASE_CATALOG_LOCALE,
  type CatalogOverride,
  type MessageCatalog,
  type PolicyCopy,
  SHIPPED_CATALOGS,
} from '../i18n/catalog.ts';
export {
  type AddressPart,
  type DateTimeOptions,
  DEFAULT_ADDRESS_ORDER,
  formatAddress,
  formatDate,
  formatDateParts,
  formatDateTime,
  formatMoney,
  formatTime,
} from '../i18n/format.ts';
export { createI18n, type DateTimeSettings, type I18n, type I18nSettings } from '../i18n/i18n.ts';
export { canonicalLocale } from '../i18n/locale.ts';
export type { DeclineCode } from '../payments/port.ts';
export type { GuestInput, ValidGuest } from '../profiles/types.ts';
export {
  detectNameScript,
  normalizeEmail,
  normalizePhone,
  validateGuestInput,
} from '../profiles/validation.ts';
