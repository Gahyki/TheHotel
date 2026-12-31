import type { ErrorCode } from '../core/errors.ts';
import type { IsoDate, Locale, LocalizedText, LocalTime, TimeZone } from '../core/types.ts';
import type { DeclineCode } from '../payments/port.ts';
import {
  BASE_CATALOG_LOCALE,
  type CatalogOverride,
  type MessageCatalog,
  type PolicyCopy,
  SHIPPED_CATALOGS,
} from './catalog.ts';
import {
  type DateTimeOptions,
  droppedFields,
  formatDate,
  formatDateParts,
  formatDateTime,
  formatTime,
} from './format.ts';
import { canonicalLocale, localeParents, rankAcceptLanguage, sameScript } from './locale.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

/** The site's languages. The same object configures the server (settings.i18n) and the browser. */
export interface I18nSettings {
  /** BCP 47 tags the site offers, e.g. ['ja', 'en', 'zh-CN']. At least one. */
  locales: readonly Locale[];
  /** One of locales: what a guest gets when nothing they ask for is offered. */
  defaultLocale: Locale;
  /**
   * Tags to try, in order, before a locale's own parents, for text and messages, and when matching
   * a guest's language: e.g. { 'zh-HK': ['zh-TW'], ko: ['en'] }.
   */
  fallbacks?: Readonly<Record<Locale, readonly Locale[]>>;
  /** Messages that replace or add to the shipped catalogs, by locale (a new locale needs none). */
  messages?: Readonly<Record<Locale, CatalogOverride>>;
  /**
   * How the site writes dates and times (DateTimeOptions: Intl options over the formatters'
   * defaults), for every locale, and `locales[tag]` over that for a locale and its parents (en-GB
   * takes en's). Without it each locale writes them its own way: "3:00 PM" in en, "15:00" in ja.
   * The I18n's formatters and the policy text use it.
   */
  dateTime?: DateTimeSettings;
}

export interface DateTimeSettings extends DateTimeOptions {
  locales?: Readonly<Record<Locale, DateTimeOptions>>;
}

/** Locale lookups and messages for one site configuration. Build it once with createI18n. */
export interface I18n {
  readonly locales: readonly Locale[];
  readonly defaultLocale: Locale;
  /** True for one of the site's locales, in any case ("zh-cn" is zh-CN). */
  isLocale(value: unknown): value is Locale;
  /** The site locale a tag means, by its fallbacks, parents or script, or null when none fits. */
  match(tag: unknown): Locale | null;
  /** The site locale for an Accept-Language header, else the default. */
  negotiate(acceptLanguage: string | null): Locale;
  /**
   * Where text and messages for a locale come from, in order: the locale, its configured
   * fallbacks, its parents (zh-TW, zh-Hant-TW, zh-Hant), then the default locale and its parents,
   * then en (the shipped base catalog).
   */
  chain(locale: Locale): readonly Locale[];
  /**
   * The text for a locale along its chain; after the locale's own part, any key of the same
   * language and script (zh-HK finds zh-TW); then the default's part; else the first entry.
   */
  localize(text: LocalizedText, locale: Locale): string;
  /**
   * Like localize, but only the locale's own part and its script: null rather than another
   * language.
   */
  localizeIfPresent(text: LocalizedText | null, locale: Locale): string | null;
  errorMessage(code: ErrorCode, locale: Locale): string;
  /** Every error message for one locale, for a browser bundle. */
  errorMessages(locale: Locale): Record<ErrorCode, string>;
  declineMessage(code: DeclineCode, locale: Locale): string;
  policyCopy(locale: Locale): PolicyCopy;
  /**
   * The language a locale's policy text is written in: the first tag of its chain with policy copy
   * (shipped, or the site's), or the locale itself when it is that language in a regional form
   * (en-GB for en, zh-TW for zh-Hant). policyCopy takes every sentence from that language and the
   * text formats its dates in it too, so a locale without copy gets one language throughout, never
   * English words with French dates.
   */
  policyLocale(locale: Locale): Locale;
  /**
   * The site's label for a zone in a locale (catalog timeZones) from the locale's own language and
   * script only (en-GB finds en's, ko never finds ja's), else its Intl name in that language
   * ("Eastern Time"; "GMT+12:00" for Etc/GMT-12) as of `at`: zones change their offsets and names
   * over the years, so pass the instant the label is about (a policy text passes its check-in).
   */
  timeZoneLabel(timeZone: TimeZone, locale: Locale, at: Date): string;
  /** formatDate with the site's dateTime options for the locale. */
  formatDate(date: IsoDate, locale: Locale): string;
  /** formatDateParts with the site's dateTime options for the locale. */
  formatDateParts(date: IsoDate, locale: Locale): Intl.DateTimeFormatPart[];
  /** formatTime with the site's dateTime options for the locale. */
  formatTime(time: LocalTime, locale: Locale): string;
  /** formatDateTime with the site's dateTime options for the locale (the policy text's deadlines). */
  formatDateTime(instant: Date, timeZone: TimeZone, locale: Locale): string;
}

const TAG_IN_TEXT = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;

/**
 * Checks one DateTimeOptions: objects of Intl options without a zone of their own, which Intl
 * accepts over the defaults and which keep a date's year, month and day and a time's hour and
 * minute (a stored policy deadline without them would state another instant) and write the month
 * in more than one letter (M is March or May). Returns a copy.
 */
function checkDateTimeOptions(value: unknown, what: string): DateTimeOptions {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} must be an object`);
  }
  const out: DateTimeOptions = {};
  for (const [key, options] of Object.entries(value)) {
    if (key !== 'date' && key !== 'time') throw new Error(`${what}.${key} is not date or time`);
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new Error(`${what}.${key} must be Intl.DateTimeFormat options`);
    }
    for (const field of ['timeZone', 'timeZoneName']) {
      if (Object.hasOwn(options, field)) {
        throw new Error(`${what}.${key}.${field}: the zone is the formatter's, not the site's`);
      }
    }
    if ((options as Intl.DateTimeFormatOptions).month === 'narrow') {
      throw new Error(`${what}.${key}.month 'narrow' is one letter, which names no one month`);
    }
    out[key] = { ...options };
  }
  try {
    // The date and time together, and the date alone (there a time field is not overwritten).
    formatDateTime(new Date(0), 'UTC', 'en', out);
    formatDate('2000-01-01' as IsoDate, 'en', out.date);
  } catch (error) {
    throw new Error(`${what} is not valid Intl.DateTimeFormat options: ${String(error)}`, {
      cause: error,
    });
  }
  const dropped = droppedFields(out);
  if (dropped.length > 0) {
    throw new Error(`${what} leaves out ${dropped.join(', ')}: dates and times need each`);
  }
  return out;
}

/**
 * Checks I18nSettings: canonical, distinct locales, a default among them, valid fallback tags,
 * catalogs whose messages are strings and date and time options Intl takes. Returns them with every
 * tag canonical; throws otherwise.
 */
export function validateI18nSettings(settings: I18nSettings): I18nSettings {
  const tag = (value: unknown, what: string): Locale => {
    const canonical = canonicalLocale(value);
    if (!canonical || !TAG_IN_TEXT.test(canonical)) {
      throw new Error(`${what} is not a BCP 47 language tag: ${String(value)}`);
    }
    return canonical;
  };
  if (!Array.isArray(settings?.locales) || settings.locales.length === 0) {
    throw new Error('i18n.locales must list at least one locale');
  }
  const locales = settings.locales.map((locale) => tag(locale, 'i18n.locales entry'));
  if (new Set(locales).size !== locales.length) throw new Error('i18n.locales has duplicates');
  const defaultLocale = tag(settings.defaultLocale, 'i18n.defaultLocale');
  if (!locales.includes(defaultLocale)) {
    throw new Error('i18n.defaultLocale must be one of i18n.locales');
  }
  const fallbacks = Object.fromEntries(
    Object.entries(settings.fallbacks ?? {}).map(([from, list]) => {
      if (!Array.isArray(list)) throw new Error(`i18n.fallbacks.${from} must be a list`);
      return [tag(from, 'i18n.fallbacks key'), list.map((to) => tag(to, `i18n.fallbacks.${from}`))];
    }),
  );
  const messages = Object.fromEntries(
    Object.entries(settings.messages ?? {}).map(([locale, catalog]) => {
      for (const [section, entries] of Object.entries(catalog ?? {})) {
        const bad =
          typeof entries !== 'object' ||
          entries === null ||
          Object.values(entries).some((message) => typeof message !== 'string');
        if (!['errors', 'declines', 'policy', 'timeZones'].includes(section) || bad) {
          throw new Error(`i18n.messages.${locale}.${section} must map names to strings`);
        }
      }
      const key = tag(locale, 'i18n.messages key');
      checkPolicyCopy(key, catalog?.policy);
      return [key, catalog];
    }),
  );
  const dateTime =
    settings.dateTime === undefined ? undefined : checkDateTime(settings.dateTime, tag);
  return { locales, defaultLocale, fallbacks, messages, ...(dateTime ? { dateTime } : {}) };
}

const POLICY_KEYS = Object.keys(
  (SHIPPED_CATALOGS[BASE_CATALOG_LOCALE] as MessageCatalog).policy,
) as Array<keyof PolicyCopy>;

/**
 * A policy override in a language TheHotel ships no copy for must give every sentence: the rest
 * would come from another language, and the stored policy text would mix two.
 */
function checkPolicyCopy(locale: Locale, policy: CatalogOverride['policy']): void {
  if (policy === undefined) return;
  const shipped = Object.keys(SHIPPED_CATALOGS).some((tag) => sameScript(tag, locale));
  const missing = POLICY_KEYS.filter((key) => typeof policy?.[key] !== 'string');
  if (!shipped && missing.length > 0) {
    throw new Error(
      `i18n.messages.${locale}.policy needs every sentence (no shipped copy is in its language): ${missing.join(', ')}`,
    );
  }
}

function checkDateTime(
  value: DateTimeSettings,
  tag: (value: unknown, what: string) => Locale,
): DateTimeSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('i18n.dateTime must be an object');
  }
  const { locales: byLocale, ...all } = value;
  const out: DateTimeSettings = checkDateTimeOptions(all, 'i18n.dateTime');
  if (byLocale === undefined) return out;
  if (typeof byLocale !== 'object' || byLocale === null || Array.isArray(byLocale)) {
    throw new Error('i18n.dateTime.locales must map locales to date and time options');
  }
  out.locales = Object.fromEntries(
    Object.entries(byLocale).map(([locale, options]) => {
      const key = tag(locale, 'i18n.dateTime.locales key');
      return [key, checkDateTimeOptions(options, `i18n.dateTime.locales.${key}`)];
    }),
  );
  return out;
}

type Section = 'errors' | 'declines' | 'policy' | 'timeZones';

/** Builds the lookups for a site's I18nSettings (validated first; throws on bad settings). */
export function createI18n(input: I18nSettings): I18n {
  const settings = validateI18nSettings(input);
  const { locales, defaultLocale } = settings;
  const fallbacks = settings.fallbacks ?? {};
  const overrides = settings.messages ?? {};
  const chains = new Map<Locale, Locale[]>();
  const dateTime = settings.dateTime ?? {};
  // The site's options for a locale: those for every locale, then the first of its own and its
  // parents' (en-GB, then en).
  const formatsFor = (input: Locale): DateTimeOptions => {
    const locale = canonicalLocale(input);
    const own = locale
      ? localeParents(locale)
          .map((tag) => dateTime.locales?.[tag])
          .find((options) => options !== undefined)
      : undefined;
    return { date: { ...dateTime.date, ...own?.date }, time: { ...dateTime.time, ...own?.time } };
  };

  const own = (locale: Locale): Locale[] => {
    const tags = [
      locale,
      ...(fallbacks[locale] ?? []).flatMap(localeParents),
      ...localeParents(locale),
    ];
    return [...new Set(tags)];
  };
  const chain = (input: Locale): Locale[] => {
    const locale = canonicalLocale(input) ?? defaultLocale;
    let found = chains.get(locale);
    if (!found) {
      found = [...new Set([...own(locale), ...own(defaultLocale), BASE_CATALOG_LOCALE])];
      // Only the site's own locales are kept: any other tag could come from a request.
      if (locales.includes(locale)) chains.set(locale, found);
    }
    return found;
  };
  const isLocale = (value: unknown): value is Locale => {
    const canonical = canonicalLocale(value);
    return canonical !== null && locales.includes(canonical);
  };
  const match = (value: unknown): Locale | null => {
    const tag = canonicalLocale(value);
    if (!tag) return null;
    const direct = own(tag).find((candidate) => locales.includes(candidate));
    return direct ?? locales.find((locale) => sameScript(locale, tag)) ?? null;
  };

  const messageIn = (
    tags: readonly Locale[],
    section: Section,
    key: string,
  ): string | undefined => {
    for (const tag of tags) {
      const entries = [overrides[tag]?.[section], SHIPPED_CATALOGS[tag]?.[section]];
      for (const table of entries) {
        const value = (table as Readonly<Record<string, string>> | undefined)?.[key];
        if (typeof value === 'string' && Object.hasOwn(table as object, key)) return value;
      }
    }
    return undefined;
  };
  const message = (locale: Locale, section: Section, key: string): string | undefined =>
    messageIn(chain(locale), section, key);
  // The chain's tags in the locale's own language and script, so no label crosses to another.
  const sameLanguage = (locale: Locale): Locale[] =>
    chain(locale).filter((candidate) => sameScript(candidate, locale));
  const base = SHIPPED_CATALOGS[BASE_CATALOG_LOCALE] as MessageCatalog;

  const pick = (text: LocalizedText, locale: Locale, tags: readonly Locale[]): string | null => {
    const keys = Object.keys(text);
    const byTag = new Map(keys.map((key) => [canonicalLocale(key) ?? key, key]));
    for (const tag of tags) {
      const key = byTag.get(tag);
      if (key !== undefined) return text[key] as string;
    }
    const near = [...byTag.keys()].find((tag) => TAG_IN_TEXT.test(tag) && sameScript(tag, locale));
    return near === undefined ? null : (text[byTag.get(near) as string] as string);
  };

  return {
    locales,
    defaultLocale,
    isLocale,
    match,
    negotiate: (acceptLanguage) => {
      for (const tag of rankAcceptLanguage(acceptLanguage)) {
        const found = match(tag);
        if (found) return found;
      }
      return defaultLocale;
    },
    chain,
    localize: (text, input) => {
      const locale = canonicalLocale(input) ?? defaultLocale;
      return (
        pick(text, locale, own(locale)) ??
        pick(text, defaultLocale, chain(defaultLocale)) ??
        Object.values(text)[0] ??
        ''
      );
    },
    localizeIfPresent: (text, input) => {
      const locale = canonicalLocale(input);
      return text && locale ? pick(text, locale, own(locale)) : null;
    },
    errorMessage: (code, locale) =>
      message(locale, 'errors', code) ??
      message(locale, 'errors', 'INTERNAL') ??
      base.errors.INTERNAL,
    errorMessages: (locale) => {
      const out = {} as Record<ErrorCode, string>;
      for (const code of Object.keys(base.errors) as ErrorCode[]) {
        out[code] = message(locale, 'errors', code) ?? base.errors[code];
      }
      return out;
    },
    declineMessage: (code, locale) =>
      message(locale, 'declines', code) ??
      message(locale, 'declines', 'other') ??
      base.declines.other,
    policyCopy: (locale) => {
      const out = {} as PolicyCopy;
      for (const key of POLICY_KEYS) {
        out[key] = message(locale, 'policy', key) ?? base.policy[key];
      }
      return out;
    },
    policyLocale: (input) => {
      const locale = canonicalLocale(input) ?? defaultLocale;
      // validateI18nSettings makes sure the copy of that tag's language is whole.
      const tag =
        chain(locale).find(
          (candidate) => overrides[candidate]?.policy || SHIPPED_CATALOGS[candidate],
        ) ?? BASE_CATALOG_LOCALE;
      return sameScript(tag, locale) ? locale : tag;
    },
    timeZoneLabel: (timeZone, input, at) => {
      const locale = canonicalLocale(input) ?? defaultLocale;
      const label = messageIn(sameLanguage(locale), 'timeZones', timeZone);
      return label ?? intlZoneName(timeZone, chain(locale), at);
    },
    formatDate: (date, locale) => formatDate(date, locale, formatsFor(locale).date),
    formatDateParts: (date, locale) => formatDateParts(date, locale, formatsFor(locale).date),
    formatTime: (time, locale) => formatTime(time, locale, formatsFor(locale).time),
    formatDateTime: (instant, timeZone, locale) =>
      formatDateTime(instant, timeZone, locale, formatsFor(locale)),
  };
}

/**
 * Intl's generic name for the zone at an instant ("Eastern Time", "日本標準時"; "GMT+12:00" for
 * Etc/GMT-12, a fixed offset whose IANA name has the inverted sign), else the IANA name. The
 * instant matters: Europe/Lisbon was on Central European time in 1970 and is on Western European
 * time now.
 */
function intlZoneName(timeZone: TimeZone, tags: readonly Locale[], at: Date): string {
  try {
    const name = new Intl.DateTimeFormat([...tags], { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    return name || timeZone;
  } catch {
    return timeZone;
  }
}

const cache = new WeakMap<object, I18n>();

/** The I18n of a settings object, built once per object. */
export function i18nFor(settings: { i18n: I18nSettings }): I18n {
  let i18n = cache.get(settings.i18n);
  if (!i18n) {
    i18n = createI18n(settings.i18n);
    cache.set(settings.i18n, i18n);
  }
  return i18n;
}
