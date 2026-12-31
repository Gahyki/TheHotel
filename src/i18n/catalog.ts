import type { ErrorCode } from '../core/errors.ts';
import type { DeclineCode } from '../payments/port.ts';
import * as en from './messages/en.ts';
import * as ja from './messages/ja.ts';
import * as ko from './messages/ko.ts';
import * as zhHans from './messages/zh-Hans.ts';
import * as zhHant from './messages/zh-Hant.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

/**
 * The sentences of a cancellation policy. Placeholders: {until} and {from} (a local date and
 * time), {percent} ("50%"), {checkIn} (the check-in date and time), {zone} (the time zone's label).
 */
export interface PolicyCopy {
  free: string;
  charge: string;
  between: string;
  after: string;
  always: string;
  nonRefundable: string;
  footer: string;
}

/** Every message of one language. */
export interface MessageCatalog {
  errors: Record<ErrorCode, string>;
  declines: Record<DeclineCode, string>;
  policy: PolicyCopy;
  /** Labels for time zones by IANA name, e.g. { 'America/New_York': 'New York time (ET)' }. */
  timeZones?: Readonly<Record<string, string>>;
}

/**
 * Messages a site replaces or adds for one locale; anything missing comes from the fallback chain.
 */
export interface CatalogOverride {
  errors?: Partial<Record<ErrorCode, string>>;
  declines?: Partial<Record<DeclineCode, string>>;
  policy?: Partial<PolicyCopy>;
  timeZones?: Readonly<Record<string, string>>;
}

/**
 * The catalogs TheHotel ships, by BCP 47 tag. zh-Hans serves zh-CN and zh-SG, zh-Hant serves zh-TW
 * and zh-HK, through the fallback chain. A site uses them only for locales it lists.
 */
export const SHIPPED_CATALOGS: Readonly<Record<string, MessageCatalog>> = {
  en,
  ja,
  'zh-Hans': zhHans,
  'zh-Hant': zhHant,
  ko,
};

/** The shipped catalog every chain ends with, so every message exists. */
export const BASE_CATALOG_LOCALE = 'en';

/** Replaces each {name} in a template with its value; an unknown name stays as written. */
export function interpolate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(values, name) ? (values[name] as string) : match,
  );
}
