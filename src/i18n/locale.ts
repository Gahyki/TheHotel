import type { Locale } from '../core/types.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.

/** The canonical form of a BCP 47 tag ("zh-cn" -> "zh-CN"), or null when it is not one. */
export function canonicalLocale(tag: unknown): Locale | null {
  if (typeof tag !== 'string' || tag.trim() === '' || tag.length > 64) return null;
  try {
    const [canonical] = Intl.getCanonicalLocales(tag.trim());
    return canonical ?? null;
  } catch {
    return null;
  }
}

interface Parts {
  language: string;
  script: string;
  region: string | undefined;
}

// The most recently used tags, so tags from request headers cannot grow it without end.
export const PARTS_CACHE_SIZE = 256;
const partsCache = new Map<string, Parts>();

/** How many tags localeParts keeps (at most PARTS_CACHE_SIZE). */
export function localePartsCached(): number {
  return partsCache.size;
}

/** Language, likely script (zh-TW -> Hant, zh -> Hans) and region of a canonical tag. */
export function localeParts(tag: Locale): Parts {
  let parts = partsCache.get(tag);
  if (parts) {
    partsCache.delete(tag);
  } else {
    const locale = new Intl.Locale(tag);
    const likely = locale.maximize();
    parts = { language: locale.language, script: likely.script ?? '', region: locale.region };
    if (partsCache.size >= PARTS_CACHE_SIZE) {
      partsCache.delete(partsCache.keys().next().value as string);
    }
  }
  partsCache.set(tag, parts);
  return parts;
}

/**
 * The tag and its parents, most specific first, never crossing to another script: "zh-TW" gives
 * zh-TW, zh-Hant-TW, zh-Hant (not zh, which is Simplified); "en-GB" gives en-GB, en-Latn-GB,
 * en-Latn, en.
 */
export function localeParents(tag: Locale): Locale[] {
  const { language, script, region } = localeParts(tag);
  const out = [tag];
  if (script) {
    if (region) {
      if (localeParts(`${language}-${region}`).script === script) out.push(`${language}-${region}`);
      out.push(`${language}-${script}-${region}`);
    }
    out.push(`${language}-${script}`);
  }
  if (localeParts(language).script === script) out.push(language);
  return [...new Set(out)];
}

/** Same language and likely script, e.g. zh-HK and zh-TW, or en-US and en-GB. */
export function sameScript(a: Locale, b: Locale): boolean {
  const pa = localeParts(a);
  const pb = localeParts(b);
  return pa.language === pb.language && pa.script === pb.script;
}

/** Entries of an Accept-Language header that are read; browsers send a handful. */
const MAX_ACCEPT_LANGUAGE_ENTRIES = 16;

/**
 * Accept-Language entries by preference: q descending, then order; q=0 and "*" left out. Only the
 * first MAX_ACCEPT_LANGUAGE_ENTRIES are read.
 */
export function rankAcceptLanguage(header: string | null): Locale[] {
  if (!header) return [];
  return header
    .split(',', MAX_ACCEPT_LANGUAGE_ENTRIES)
    .map((entry, index) => {
      const [tag = '', ...params] = entry.split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { tag: canonicalLocale(tag), q: q ? Number(q.slice(2)) : 1, index };
    })
    .filter(
      (entry): entry is { tag: Locale; q: number; index: number } =>
        entry.tag !== null && Number.isFinite(entry.q) && entry.q > 0,
    )
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((entry) => entry.tag);
}
