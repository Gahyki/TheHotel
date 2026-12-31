import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import { createI18n, type I18nSettings, validateI18nSettings } from './i18n.ts';
import { canonicalLocale, localeParents, localePartsCached, PARTS_CACHE_SIZE } from './locale.ts';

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

describe("the site's dates and times", () => {
  const instant = new Date('2028-02-28T15:00:00Z');

  it("are each locale's own without settings", () => {
    expect(site.formatTime('00:00', 'en')).toBe('12:00 AM');
    expect(site.formatTime('15:00', 'zh-TW')).toBe('下午3:00');
    expect(site.formatDate('2028-02-29' as IsoDate, 'zh-CN')).toBe('2028年2月29日周二');
    expect(site.formatDateTime(instant, 'Asia/Tokyo', 'ja')).toBe('2028年2月29日(火) 0:00');
  });

  it('follow dateTime for every locale, and a locale or its parent over that', () => {
    const settings = {
      locales: ['en', 'en-US', 'en-GB', 'ja', 'zh-TW'],
      defaultLocale: 'en',
      dateTime: {
        time: { hour: '2-digit', hourCycle: 'h23' },
        locales: {
          'en-us': { time: { hour: 'numeric', hourCycle: 'h12' } },
          en: { date: { weekday: 'long' } },
        },
      },
    } satisfies I18nSettings;
    const i18n = createI18n(settings);
    expect(validateI18nSettings(settings).dateTime?.locales).toHaveProperty('en-US');
    for (const locale of ['ja', 'zh-TW', 'ko', 'en-GB']) {
      expect(i18n.formatTime('00:00', locale)).toBe('00:00');
      expect(i18n.formatTime('15:00', locale)).toBe('15:00');
    }
    expect(i18n.formatTime('15:00', 'en-US')).toBe('3:00 PM');
    expect(i18n.formatDate('2028-02-29' as IsoDate, 'en-GB')).toBe('Tuesday, 29 Feb 2028');
    expect(i18n.formatDate('2028-02-29' as IsoDate, 'en-US')).toBe('Tue, Feb 29, 2028');
    expect(i18n.formatDateParts('2028-02-29' as IsoDate, 'en').at(0)).toEqual({
      type: 'weekday',
      value: 'Tuesday',
    });
    expect(i18n.formatDateTime(instant, 'Asia/Tokyo', 'zh-TW')).toBe('2028年2月29日週二 00:00');
    expect(i18n.formatDateTime(instant, 'America/New_York', 'en')).toBe(
      'Monday, Feb 28, 2028, 10:00',
    );
  });

  it('refuse options Intl does not take, or a zone of their own', () => {
    const at = (dateTime: unknown) => () =>
      createI18n({ locales: ['en'], defaultLocale: 'en', dateTime } as I18nSettings);
    expect(at('h23')).toThrow(/i18n.dateTime must be an object/);
    expect(at({ clock: {} })).toThrow(/not date or time/);
    expect(at({ time: 'h23' })).toThrow(/Intl.DateTimeFormat options/);
    expect(at({ time: { hourCycle: 'h25' } })).toThrow(/not valid Intl/);
    expect(at({ date: { dateStyle: 'full' } })).toThrow(/not valid Intl/);
    expect(at({ time: { timeZone: 'Asia/Tokyo' } })).toThrow(/time.timeZone/);
    expect(at({ date: { timeZoneName: 'short' } })).toThrow(/date.timeZoneName/);
    expect(at({ locales: [] })).toThrow(/dateTime.locales must map/);
    expect(at({ locales: { 'not a tag': {} } })).toThrow(/BCP 47/);
    expect(at({ locales: { ja: { time: { minute: 'long' } } } })).toThrow(/locales.ja/);
    expect(at({ date: { hour: 'often' } })).toThrow(/not valid Intl/);
    expect(at({ locales: { ja: { date: { dateStyle: 'long' } } } })).toThrow(
      /locales.ja is not valid Intl/,
    );
  });

  it('refuse options that leave out a part a deadline needs', () => {
    const at = (dateTime: unknown) => () =>
      createI18n({ locales: ['en'], defaultLocale: 'en', dateTime } as I18nSettings);
    expect(at({ time: { minute: undefined } })).toThrow(/leaves out time.minute, dateTime.minute/);
    expect(at({ time: { hour: undefined, minute: undefined } })).toThrow(/time.hour/);
    expect(at({ date: { year: undefined } })).toThrow(/leaves out date.year, dateTime.year/);
    expect(at({ date: { year: undefined, month: undefined, day: undefined } })).toThrow(
      /date.month.*date.day/,
    );
    expect(at({ locales: { ja: { date: { day: undefined } } } })).toThrow(/locales.ja leaves out/);
    // One letter names no one month: M is March or May.
    expect(at({ date: { month: 'narrow' } })).toThrow(/i18n.dateTime.date.month 'narrow'/);
    expect(at({ time: { month: 'narrow' } })).toThrow(/i18n.dateTime.time.month 'narrow'/);
    expect(at({ locales: { ja: { date: { month: 'narrow' } } } })).toThrow(/locales.ja.date.month/);
    // A weekday is not needed; nor a 24-hour clock or a long month.
    const kept = { date: { weekday: undefined, month: 'long' }, time: { hourCycle: 'h23' } };
    expect(at(kept)).not.toThrow();
    expect(
      createI18n({
        locales: ['en'],
        defaultLocale: 'en',
        dateTime: kept,
      } as I18nSettings).formatTime('15:30', 'en'),
    ).toBe('15:30');
  });

  it('give a time the zone shows twice its offset', () => {
    // 2026-11-01: New York's clocks go back at 02:00 EDT, so 01:30 comes twice.
    const first = new Date('2026-11-01T05:30:00Z');
    const second = new Date('2026-11-01T06:30:00Z');
    expect(site.formatDateTime(first, 'America/New_York', 'en')).toBe(
      'Sun, Nov 1, 2026, 1:30 AM GMT-4',
    );
    expect(site.formatDateTime(second, 'America/New_York', 'en')).toBe(
      'Sun, Nov 1, 2026, 1:30 AM GMT-5',
    );
    expect(site.formatDateTime(new Date('2026-11-01T04:59:00Z'), 'America/New_York', 'en')).toBe(
      'Sun, Nov 1, 2026, 12:59 AM',
    );
    expect(site.formatDateTime(new Date('2026-11-01T07:00:00Z'), 'America/New_York', 'en')).toBe(
      'Sun, Nov 1, 2026, 2:00 AM',
    );
    // Lord Howe goes back half an hour.
    expect(site.formatDateTime(new Date('2028-04-01T14:45:00Z'), 'Australia/Lord_Howe', 'en')).toBe(
      'Sun, Apr 2, 2028, 1:45 AM GMT+11',
    );
    expect(site.formatDateTime(new Date('2028-04-01T15:15:00Z'), 'Australia/Lord_Howe', 'en')).toBe(
      'Sun, Apr 2, 2028, 1:45 AM GMT+10:30',
    );
    // Troll goes back two hours, so 01:00 to 02:59 come twice.
    expect(site.formatDateTime(new Date('2026-10-24T23:30:00Z'), 'Antarctica/Troll', 'en')).toBe(
      'Sun, Oct 25, 2026, 1:30 AM GMT+2',
    );
    expect(site.formatDateTime(new Date('2026-10-25T01:30:00Z'), 'Antarctica/Troll', 'en')).toBe(
      'Sun, Oct 25, 2026, 1:30 AM GMT+0',
    );
    expect(site.formatDateTime(new Date('2026-10-25T03:00:00Z'), 'Antarctica/Troll', 'en')).toBe(
      'Sun, Oct 25, 2026, 3:00 AM',
    );
    // Clocks going forward skip times; none is shown twice.
    expect(site.formatDateTime(new Date('2026-03-08T07:30:00Z'), 'America/New_York', 'en')).toBe(
      'Sun, Mar 8, 2026, 3:30 AM',
    );
  });
});

describe('Accept-Language from any request', () => {
  it('reads its first 16 entries only', () => {
    const junk = Array.from({ length: 16 }, (_, n) => `qq-${String(n).padStart(4, '0')}`);
    expect(site.negotiate(`${junk.join(',')},en`)).toBe('ja');
    expect(site.negotiate(`${junk.slice(1).join(',')},en`)).toBe('en');
  });

  it('keeps at most PARTS_CACHE_SIZE tags however many distinct ones arrive', () => {
    for (let n = 0; n < 50; n++) {
      const tags = Array.from(
        { length: 16 },
        (_, k) => `qq-${String(n * 16 + k).padStart(4, '0')}`,
      );
      site.negotiate(tags.join(','));
    }
    expect(localePartsCached()).toBeLessThanOrEqual(PARTS_CACHE_SIZE);
    expect(site.negotiate('ja')).toBe('ja');
  });

  it("keeps the chains of the site's own locales only", () => {
    expect(site.chain('ja')).toBe(site.chain('ja'));
    expect(site.chain('qq-0001')).toEqual(site.chain('qq-0001'));
    expect(site.chain('qq-0001')).not.toBe(site.chain('qq-0001'));
  });
});
