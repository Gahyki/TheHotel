import { describe, expect, it } from 'vitest';
import { createI18n } from './i18n.ts';
import { canonicalLocale, localeParents } from './locale.ts';

// A site with both Chinese scripts; Japanese is its default.
const site = createI18n({
  locales: ['ja', 'en', 'zh-CN', 'zh-TW', 'ko'],
  defaultLocale: 'ja',
});

describe('locale tags', () => {
  it('canonicalizes BCP 47 tags and refuses what is not one', () => {
    expect(canonicalLocale('zh-cn')).toBe('zh-CN');
    expect(canonicalLocale('EN-us')).toBe('en-US');
    expect(canonicalLocale('zh-hant-tw')).toBe('zh-Hant-TW');
    for (const tag of ['', '*', 'not a tag', 42, null, 'x'.repeat(65)]) {
      expect(canonicalLocale(tag)).toBeNull();
    }
  });

  it('walks up a tag without crossing into another script', () => {
    expect(localeParents('zh-TW')).toEqual(['zh-TW', 'zh-Hant-TW', 'zh-Hant']);
    expect(localeParents('zh-CN')).toEqual(['zh-CN', 'zh-Hans-CN', 'zh-Hans', 'zh']);
    expect(localeParents('zh-Hant-HK')).toEqual(['zh-Hant-HK', 'zh-HK', 'zh-Hant']);
    expect(localeParents('en-GB')).toEqual(['en-GB', 'en-Latn-GB', 'en-Latn', 'en']);
    expect(localeParents('sr-Latn')).toEqual(['sr-Latn']);
  });
});

describe('matching a guest to the site', () => {
  it('maps Chinese variants to the simplified or traditional locale the site has', () => {
    expect(site.negotiate('zh-TW,zh;q=0.9')).toBe('zh-TW');
    expect(site.negotiate('zh-Hant-HK')).toBe('zh-TW');
    expect(site.negotiate('zh-HK')).toBe('zh-TW');
    expect(site.negotiate('zh-Hans-CN,en;q=0.5')).toBe('zh-CN');
    expect(site.negotiate('zh')).toBe('zh-CN');
    expect(site.negotiate('zh-SG')).toBe('zh-CN');
  });

  it('lets an explicit script win over the region', () => {
    expect(site.negotiate('zh-Hans-TW')).toBe('zh-CN');
    expect(site.negotiate('zh-Hant-CN')).toBe('zh-TW');
  });

  it("honours q values, regional variants and the site's default", () => {
    expect(site.negotiate('fr;q=1, ko;q=0.8, ja;q=0.9')).toBe('ja');
    expect(site.negotiate('en-GB')).toBe('en');
    expect(site.negotiate('fr, de')).toBe('ja');
    expect(site.negotiate(null)).toBe('ja');
    expect(site.negotiate('*')).toBe('ja');
  });

  it('matches one tag, in any case, to a site locale or nothing', () => {
    expect(site.match('ZH-tw')).toBe('zh-TW');
    expect(site.match('en-AU')).toBe('en');
    expect(site.match('fr')).toBeNull();
    expect(site.match('toString')).toBeNull();
    expect(site.isLocale('zh-cn')).toBe(true);
    expect(site.isLocale('zh')).toBe(false);
  });

  it('follows fallbacks the site configures, then parents', () => {
    const custom = createI18n({
      locales: ['en-GB', 'fr'],
      defaultLocale: 'en-GB',
      fallbacks: { 'fr-CA': ['fr'], 'en-US': ['en-GB'] },
    });
    expect(custom.match('fr-CA')).toBe('fr');
    expect(custom.match('en-US')).toBe('en-GB');
    expect(custom.match('en')).toBe('en-GB');
    expect(custom.chain('fr-CA')).toEqual([
      'fr-CA',
      'fr',
      'fr-Latn',
      'fr-Latn-CA',
      'en-GB',
      'en-Latn-GB',
      'en-Latn',
      'en',
    ]);
  });
});

describe('localize', () => {
  const text = {
    en: 'Hello',
    ja: 'こんにちは',
    'zh-CN': '你好',
    'zh-TW': '妳好',
    ko: '안녕하세요',
  };

  it('reads the text for a locale, its parents and its script', () => {
    expect(site.localize(text, 'zh-TW')).toBe('妳好');
    expect(site.localize(text, 'zh-HK')).toBe('妳好');
    expect(site.localize(text, 'zh-Hans')).toBe('你好');
    expect(site.localize(text, 'ko-KR')).toBe('안녕하세요');
  });

  it("falls back to the site's default, then English, then whatever there is", () => {
    expect(site.localize(text, 'fr')).toBe('こんにちは');
    expect(site.localize({ en: 'Hello', ko: '안녕' }, 'fr')).toBe('Hello');
    expect(site.localize({ de: 'Hallo' }, 'fr')).toBe('Hallo');
    expect(site.localize({ en: 'Hello' }, 'not a tag')).toBe('Hello');
  });

  it('finds keys written in another case, and only the reader’s own forms when asked', () => {
    expect(site.localize({ 'zh-tw': '妳好', en: 'Hi' }, 'zh-TW')).toBe('妳好');
    expect(site.localizeIfPresent({ en: 'Romanized' }, 'ja')).toBeNull();
    expect(site.localizeIfPresent({ en: 'Romanized' }, 'en-GB')).toBe('Romanized');
    expect(site.localizeIfPresent(null, 'en')).toBeNull();
  });
});

describe('createI18n', () => {
  it('refuses a site without locales, a default it does not offer, or bad tags', () => {
    expect(() => createI18n({ locales: [], defaultLocale: 'en' })).toThrow(/at least one/);
    expect(() => createI18n({ locales: ['en'], defaultLocale: 'ja' })).toThrow(/defaultLocale/);
    expect(() => createI18n({ locales: ['en', 'EN'], defaultLocale: 'en' })).toThrow(/duplicates/);
    expect(() => createI18n({ locales: ['english'], defaultLocale: 'english' })).toThrow(/BCP 47/);
    expect(() =>
      createI18n({ locales: ['en'], defaultLocale: 'en', fallbacks: { ko: ['nope nope'] } }),
    ).toThrow(/BCP 47/);
    expect(() =>
      createI18n({
        locales: ['en'],
        defaultLocale: 'en',
        messages: { en: { errors: { INTERNAL: 42 as unknown as string } } },
      }),
    ).toThrow(/strings/);
  });

  it('keeps the canonical forms of the tags it was given', () => {
    const i18n = createI18n({ locales: ['zh-tw', 'EN'], defaultLocale: 'en' });
    expect(i18n.locales).toEqual(['zh-TW', 'en']);
    expect(i18n.defaultLocale).toBe('en');
  });
});
