import { describe, expect, it } from 'vitest';
import { ERROR_CODES, type ErrorCode } from '../core/errors.ts';
import { DECLINE_CODES, type DeclineCode } from '../payments/port.ts';
import { SHIPPED_CATALOGS } from './catalog.ts';
import { createI18n } from './i18n.ts';

const SHIPPED = Object.keys(SHIPPED_CATALOGS);
// A site offering every shipped language under the tags sites commonly use, and French.
const i18n = createI18n({
  locales: ['en', 'ja', 'zh-CN', 'zh-TW', 'ko', 'fr'],
  defaultLocale: 'en',
});

describe('the shipped catalogs', () => {
  it('are English, Japanese, Simplified and Traditional Chinese and Korean', () => {
    expect(SHIPPED).toEqual(['en', 'ja', 'zh-Hans', 'zh-Hant', 'ko']);
  });

  it('have a non-empty message for every error code, decline code and policy sentence', () => {
    for (const [tag, catalog] of Object.entries(SHIPPED_CATALOGS)) {
      expect(Object.keys(catalog.errors).sort(), tag).toEqual([...ERROR_CODES].sort());
      expect(Object.keys(catalog.declines).sort(), tag).toEqual([...DECLINE_CODES].sort());
      for (const message of [
        ...Object.values(catalog.errors),
        ...Object.values(catalog.declines),
        ...Object.values(catalog.policy),
      ]) {
        expect(message.trim(), tag).not.toBe('');
      }
      expect(catalog.policy.footer, tag).toContain('{zone}');
      expect(catalog.policy.footer, tag).toContain('{checkIn}');
    }
  });

  it('translate every message and give each code its own message', () => {
    for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW', 'ko']) {
      const messages = ERROR_CODES.map((code) => i18n.errorMessage(code, locale));
      expect(new Set(messages).size, locale).toBe(ERROR_CODES.length);
      const declines = DECLINE_CODES.map((code) => i18n.declineMessage(code, locale));
      expect(new Set(declines).size, locale).toBe(DECLINE_CODES.length);
      if (locale === 'en') continue;
      for (const code of ERROR_CODES) {
        expect(i18n.errorMessage(code, locale), `${locale} ${code}`).not.toBe(
          i18n.errorMessage(code, 'en'),
        );
      }
    }
    for (const code of ERROR_CODES) {
      expect(i18n.errorMessage(code, 'zh-CN'), code).not.toBe(i18n.errorMessage(code, 'zh-TW'));
    }
  });

  it('name no country, zone or currency of their own', () => {
    const all = JSON.stringify(SHIPPED_CATALOGS);
    for (const word of ['JST', 'Japan', '日本', 'Tokyo', '+81', '円', '¥', 'yen']) {
      expect(all.includes(word), word).toBe(false);
    }
  });

  it('ask for a Latin-script name without assuming a passport, which a site may not need', () => {
    for (const catalog of Object.values(SHIPPED_CATALOGS)) {
      expect(catalog.errors.NAME_ROMANIZATION_REQUIRED).not.toMatch(
        /passport|パスポート|여권|护照|護照/i,
      );
    }
  });
});

describe('the shipped wording', () => {
  it('leaves the deadline minute in the window before it: "after" excludes it in every language', () => {
    expect(SHIPPED_CATALOGS.ja?.policy.between).toContain('{from}を過ぎてから');
    expect(SHIPPED_CATALOGS.ja?.policy.after).toContain('{from}を過ぎてから');
    expect(SHIPPED_CATALOGS.ko?.policy.between).toContain('{from} 경과 후부터');
    expect(SHIPPED_CATALOGS.ko?.policy.after).toContain('{from} 경과 후에');
    for (const catalog of Object.values(SHIPPED_CATALOGS)) {
      expect(JSON.stringify(catalog.policy)).not.toContain('이후');
    }
  });

  it('uses Traditional Chinese that Taiwan and Hong Kong both read', () => {
    const text = JSON.stringify(SHIPPED_CATALOGS['zh-Hant']);
    for (const regional of ['金流', '網路', '重新整理', '房客', '+886']) {
      expect(text).not.toContain(regional);
    }
  });
});

describe('looking messages up', () => {
  it('serves zh-CN and zh-TW from zh-Hans and zh-Hant, and other tags through their parents', () => {
    expect(i18n.errorMessage('HOLD_EXPIRED', 'zh-CN')).toBe(
      SHIPPED_CATALOGS['zh-Hans']?.errors.HOLD_EXPIRED,
    );
    expect(i18n.errorMessage('HOLD_EXPIRED', 'zh-HK')).toBe(
      SHIPPED_CATALOGS['zh-Hant']?.errors.HOLD_EXPIRED,
    );
    expect(i18n.errorMessage('HOLD_EXPIRED', 'ja-JP')).toBe(
      SHIPPED_CATALOGS.ja?.errors.HOLD_EXPIRED,
    );
  });

  it('falls back through the chain for locales without a catalog, then to English', () => {
    expect(i18n.errorMessage('HOLD_EXPIRED', 'fr')).toBe(i18n.errorMessage('HOLD_EXPIRED', 'en'));
    const japaneseFirst = createI18n({ locales: ['ja', 'de'], defaultLocale: 'ja' });
    expect(japaneseFirst.errorMessage('HOLD_EXPIRED', 'de')).toBe(
      SHIPPED_CATALOGS.ja?.errors.HOLD_EXPIRED,
    );
    expect(i18n.errorMessage('HOLD_EXPIRED', 'toString')).toBe(
      i18n.errorMessage('HOLD_EXPIRED', 'en'),
    );
  });

  it('answers the generic message for codes it does not know', () => {
    expect(i18n.errorMessage('NO_SUCH_CODE' as ErrorCode, 'ja')).toBe(
      i18n.errorMessage('INTERNAL', 'ja'),
    );
    expect(i18n.errorMessage('constructor' as ErrorCode, 'ko')).toBe(
      i18n.errorMessage('INTERNAL', 'ko'),
    );
    expect(i18n.declineMessage('stolen_card' as DeclineCode, 'zh-TW')).toBe(
      i18n.declineMessage('other', 'zh-TW'),
    );
  });

  it('returns a whole table per locale, as a copy', () => {
    const table = i18n.errorMessages('ja');
    expect(Object.keys(table).sort()).toEqual([...ERROR_CODES].sort());
    table.INTERNAL = 'changed';
    expect(i18n.errorMessage('INTERNAL', 'ja')).not.toBe('changed');
    expect(i18n.errorMessages('fr').HOLD_EXPIRED).toBe(i18n.errorMessage('HOLD_EXPIRED', 'en'));
  });
});

describe("a site's own messages", () => {
  const site = createI18n({
    locales: ['en', 'ja', 'de'],
    defaultLocale: 'en',
    fallbacks: { de: ['en'] },
    messages: {
      en: { errors: { HOLD_EXPIRED: 'Your basket timed out.' } },
      de: {
        errors: { HOLD_EXPIRED: 'Ihre Reservierung ist abgelaufen.' },
        declines: { other: 'Die Zahlung wurde abgelehnt.' },
        timeZones: { 'Europe/Berlin': 'Ortszeit Berlin' },
      },
    },
  });

  it('replace a shipped message and leave the others', () => {
    expect(site.errorMessage('HOLD_EXPIRED', 'en')).toBe('Your basket timed out.');
    expect(site.errorMessage('HOLD_NOT_FOUND', 'en')).toBe(
      SHIPPED_CATALOGS.en?.errors.HOLD_NOT_FOUND,
    );
    expect(site.errorMessage('HOLD_EXPIRED', 'ja')).toBe(SHIPPED_CATALOGS.ja?.errors.HOLD_EXPIRED);
  });

  it('add a language, filling what it lacks from its fallbacks', () => {
    expect(site.errorMessage('HOLD_EXPIRED', 'de')).toBe('Ihre Reservierung ist abgelaufen.');
    expect(site.errorMessage('HOLD_NOT_FOUND', 'de')).toBe(
      SHIPPED_CATALOGS.en?.errors.HOLD_NOT_FOUND,
    );
    expect(site.errorMessage('HOLD_EXPIRED', 'de-AT')).toBe('Ihre Reservierung ist abgelaufen.');
    expect(site.declineMessage('other', 'de')).toBe('Die Zahlung wurde abgelehnt.');
    expect(site.declineMessage('expired_card', 'de')).toBe(
      SHIPPED_CATALOGS.en?.declines.expired_card,
    );
  });

  it('label time zones, else Intl names them in the language as of the instant given', () => {
    const at = new Date('2028-03-01T06:00:00.000Z');
    expect(site.timeZoneLabel('Europe/Berlin', 'de', at)).toBe('Ortszeit Berlin');
    expect(site.timeZoneLabel('America/New_York', 'en', at)).toBe('Eastern Time');
    expect(site.timeZoneLabel('Asia/Tokyo', 'ja', at)).toBe('日本標準時');
    // A fixed offset is named by it, the way a guest reads it (the IANA name's sign is inverted).
    expect(site.timeZoneLabel('Etc/GMT-12', 'en', at)).toBe('GMT+12:00');
    expect(site.timeZoneLabel('Etc/GMT+5', 'ja', at)).toBe('GMT-05:00');
    expect(site.timeZoneLabel('Etc/GMT-12', 'he', at)).toBe('GMT\u200e+12:00\u200e');
    // A zone's name is the one it has at that instant, not the one it had in 1970.
    expect(site.timeZoneLabel('Europe/Lisbon', 'en', at)).toBe('Western European Time');
    expect(site.timeZoneLabel('Europe/Lisbon', 'en', new Date(0))).toBe(
      'Central European Standard Time',
    );
    expect(site.timeZoneLabel('America/Cancun', 'en', at)).toBe('Eastern Standard Time');
    expect(site.timeZoneLabel('Australia/Lord_Howe', 'en', at)).toBe('Lord Howe Time');
  });
});

describe("a site's policy copy", () => {
  const POLICY = SHIPPED_CATALOGS.en?.policy;

  it('must be whole in a language TheHotel ships none for, so stored text keeps one language', () => {
    const partial = { fr: { policy: { free: 'Annulation gratuite jusqu’au {until}.' } } };
    expect(() =>
      createI18n({ locales: ['fr', 'en'], defaultLocale: 'en', messages: partial }),
    ).toThrow(
      /fr\.policy needs every sentence.*charge, between, after, always, nonRefundable, footer/,
    );
    expect(() =>
      createI18n({ locales: ['fr', 'en'], defaultLocale: 'en', messages: { fr: { policy: {} } } }),
    ).toThrow(/fr\.policy needs every sentence/);
    const french = Object.fromEntries(
      Object.keys(POLICY ?? {}).map((key) => [key, `fr ${key} {until} {from} {zone}`]),
    );
    const whole = createI18n({
      locales: ['fr', 'en'],
      defaultLocale: 'en',
      messages: { fr: { policy: french } },
    });
    expect(whole.policyLocale('fr')).toBe('fr');
    expect(whole.policyCopy('fr')).toEqual(french);
  });

  it('may replace single sentences in a shipped language, never taking another language', () => {
    const site = createI18n({
      locales: ['en-GB', 'ko', 'fr'],
      defaultLocale: 'en-GB',
      fallbacks: { ko: ['en-GB'] },
      messages: { 'en-GB': { policy: { free: 'Cancel free of charge until {until}.' } } },
    });
    expect(site.policyLocale('en-GB')).toBe('en-GB');
    expect(site.policyCopy('en-GB')).toEqual({
      ...POLICY,
      free: 'Cancel free of charge until {until}.',
    });
    // Korean has its own copy: no English sentence from the fallback.
    expect(site.policyCopy('ko')).toEqual(SHIPPED_CATALOGS.ko?.policy);
    // French has none: all English, the site's sentence included, and English dates.
    expect(site.policyLocale('fr')).toBe('en-GB');
    expect(site.policyCopy('fr').free).toBe('Cancel free of charge until {until}.');
    expect(site.policyCopy('fr').after).toBe(POLICY?.after);
  });
});

describe('zone labels', () => {
  const at = new Date('2027-03-10T06:00:00.000Z');
  // The docs' example: labels for ja and en only, ja the default.
  const site = createI18n({
    locales: ['ja', 'en', 'zh-CN', 'zh-TW', 'ko', 'de'],
    defaultLocale: 'ja',
    fallbacks: { de: ['en'] },
    messages: {
      ja: { timeZones: { 'Asia/Tokyo': '日本時間' } },
      en: { timeZones: { 'Asia/Tokyo': 'Japan time (JST)' } },
    },
  });

  it("come from the locale's own language and script, else from Intl in it", () => {
    expect(site.timeZoneLabel('Asia/Tokyo', 'ja', at)).toBe('日本時間');
    expect(site.timeZoneLabel('Asia/Tokyo', 'en-GB', at)).toBe('Japan time (JST)');
    expect(site.timeZoneLabel('Asia/Tokyo', 'ko', at)).toBe('일본 표준시');
    expect(site.timeZoneLabel('Asia/Tokyo', 'zh-CN', at)).toBe('日本标准时间');
    expect(site.timeZoneLabel('Asia/Tokyo', 'zh-TW', at)).toBe('日本標準時間');
    // A fallback to another language does not bring its label into German text.
    expect(site.timeZoneLabel('Asia/Tokyo', 'de', at)).toBe('Japanische Normalzeit');
  });
});
