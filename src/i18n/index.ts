export type { Locale, LocalizedText } from '../core/types.ts';
export {
  BASE_CATALOG_LOCALE,
  type CatalogOverride,
  interpolate,
  type MessageCatalog,
  type PolicyCopy,
  SHIPPED_CATALOGS,
} from './catalog.ts';
export {
  type AddressPart,
  DEFAULT_ADDRESS_ORDER,
  formatAddress,
  formatDate,
  formatDateTime,
  formatMoney,
  formatTime,
} from './format.ts';
export {
  createI18n,
  type I18n,
  type I18nSettings,
  i18nFor,
  validateI18nSettings,
} from './i18n.ts';
export { canonicalLocale, localeParents } from './locale.ts';
export { renderPolicyText } from './policy-text.ts';
