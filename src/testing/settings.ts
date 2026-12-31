import type { HotelSettings } from '../core/settings.ts';
import type { I18nSettings } from '../i18n/i18n.ts';
import type { PaymentMethod } from '../payments/port.ts';

/**
 * The site TheHotel's own tests play: the shipped catalogs' languages plus French, which has no
 * catalog and falls back to English.
 */
export const TEST_I18N: I18nSettings = {
  locales: ['en', 'ja', 'ko', 'zh-CN', 'zh-TW', 'fr'],
  defaultLocale: 'en',
};

/** The payment method ids the tests register: invented names, as a site picks its own. */
export const TEST_PAYMENT_METHODS: readonly PaymentMethod[] = [
  'card',
  'qr_wallet',
  'redirect_wallet',
  'app_wallet',
];

/**
 * Settings for createHotelDeps or resolveSettings in tests (spread before your own overrides), and
 * the site options of seedDemoData.
 */
export const TEST_SETTINGS: Pick<HotelSettings, 'i18n' | 'paymentMethods'> = {
  i18n: TEST_I18N,
  paymentMethods: TEST_PAYMENT_METHODS,
};
