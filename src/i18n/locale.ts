import { DEFAULT_LOCALE, LOCALES, type Locale, type LocalizedText } from '../core/types.ts';

export const LOCALE_KEYS: Record<Locale, keyof LocalizedText> = {
  en: 'en',
  ja: 'ja',
  'zh-CN': 'zhCN',
  'zh-TW': 'zhTW',
  ko: 'ko',
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function localize(text: LocalizedText, locale: Locale): string {
  return text[LOCALE_KEYS[locale]];
}

function matchTag(tag: string): Locale | null {
  const lower = tag.trim().toLowerCase();
  if (lower === '' || lower === '*') return null;
  const [language, ...rest] = lower.split('-');
  if (language === 'zh') {
    if (rest.includes('hant')) return 'zh-TW';
    if (rest.includes('hans')) return 'zh-CN';
    return rest.some((part) => ['tw', 'hk', 'mo'].includes(part)) ? 'zh-TW' : 'zh-CN';
  }
  return isLocale(language) ? language : null;
}

/** Picks a supported locale from an Accept-Language header value. */
export function negotiateLocale(
  acceptLanguage: string | null,
  fallback: Locale = DEFAULT_LOCALE,
): Locale {
  if (!acceptLanguage) return fallback;
  const ranked = acceptLanguage
    .split(',')
    .map((entry, index) => {
      const [tag = '', ...params] = entry.split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag, q: q ? Number(q.slice(2)) : 1, index };
    })
    .filter((entry) => Number.isFinite(entry.q) && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const entry of ranked) {
    const locale = matchTag(entry.tag);
    if (locale) return locale;
  }
  return fallback;
}
