import { Converter } from 'opencc-js';
import { describe, expect, it } from 'vitest';
import { buildPolicySnapshot } from '../cancellation/policy.ts';
import { ERROR_CODES } from '../core/errors.ts';
import type { IsoDate, Locale } from '../core/types.ts';
import { DECLINE_CODES } from '../payments/port.ts';
import { createTestClock } from '../testing/clock.ts';
import { buildDemoSeed } from '../testing/seed.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { createI18n } from './i18n.ts';
import { renderPolicyText } from './policy-text.ts';

// The shipped catalogs, under the tags a site commonly offers them by.
const LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW', 'ko'];
const i18n = createI18n({ locales: LOCALES, defaultLocale: 'en' });

const LATIN = /\p{Script=Latin}/u;
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
// U+FFFD and the usual marks of UTF-8 read as Latin-1.
const BROKEN = /\uFFFD|Ã|â€|ï¼/u;
// Chinese copy is in its own script when OpenCC changes nothing: zh-CN read as Taiwan traditional
// and converted to simplified, zh-TW read as simplified and converted to Taiwan traditional.
const toSimplified = Converter({ from: 'tw', to: 'cn' });
const toTraditional = Converter({ from: 'cn', to: 'tw' });

function expectScript(text: string, locale: Locale, label: string): void {
  expect(text.trim(), label).not.toBe('');
  expect(text, label).not.toMatch(BROKEN);
  expect(text.normalize('NFC'), label).toBe(text);
  switch (locale) {
    case 'en':
    case 'es':
      expect(text, label).toMatch(LATIN);
      for (const script of [HAN, KANA, HANGUL]) expect(text, label).not.toMatch(script);
      break;
    case 'ja':
      expect(text, label).toMatch(KANA);
      expect(text, label).not.toMatch(HANGUL);
      break;
    case 'zh-CN':
    case 'zh-TW':
      expect(text, label).toMatch(HAN);
      expect(text, label).not.toMatch(KANA);
      expect(text, label).not.toMatch(HANGUL);
      expect((locale === 'zh-CN' ? toSimplified : toTraditional)(text), label).toBe(text);
      break;
    case 'ko':
      expect(text, label).toMatch(HANGUL);
      expect(text, label).not.toMatch(KANA);
      expect(text, label).not.toMatch(HAN);
      break;
  }
}

it('tells simplified from traditional characters', () => {
  expect(toSimplified('找不到此設施。')).toBe('找不到此设施。');
  expect(toTraditional('未找到该设施。')).toBe('未找到該設施。');
});

describe('every locale is written in its own script, without broken characters', () => {
  it('error messages', () => {
    for (const locale of LOCALES) {
      for (const code of ERROR_CODES)
        expectScript(i18n.errorMessage(code, locale), locale, `${locale} ${code}`);
    }
  });

  it('decline messages', () => {
    for (const locale of LOCALES) {
      for (const code of DECLINE_CODES) {
        expectScript(i18n.declineMessage(code, locale), locale, `${locale} ${code}`);
      }
    }
  });

  it('policy text, refundable and non-refundable', () => {
    const base = { checkIn: '2028-03-01' as IsoDate, checkInTime: '15:00', timezone: 'Asia/Tokyo' };
    const snapshots = [
      buildPolicySnapshot({
        ...base,
        refundable: true,
        policyCode: 'flex',
        rules: [
          { hoursBeforeCheckIn: 72, chargeBasisPoints: 0 },
          { hoursBeforeCheckIn: 24, chargeBasisPoints: 5_000 },
          { hoursBeforeCheckIn: 0, chargeBasisPoints: 8_000 },
        ],
      }),
      buildPolicySnapshot({
        ...base,
        refundable: true,
        policyCode: 'strict',
        rules: [{ hoursBeforeCheckIn: 1, chargeBasisPoints: 2_000 }],
      }),
      buildPolicySnapshot({ ...base, refundable: true, policyCode: 'none', rules: [] }),
      buildPolicySnapshot({ ...base, refundable: false, policyCode: null, rules: [] }),
    ];
    for (const locale of LOCALES) {
      for (const snapshot of snapshots) {
        expectScript(
          renderPolicyText(snapshot, locale, i18n),
          locale,
          `${locale} ${snapshot.policyCode}`,
        );
      }
    }
  });

  it("the demo seed's tier names, which each property chooses, in the languages it has", () => {
    const seed = buildDemoSeed({ clock: createTestClock(), ...TEST_SETTINGS });
    for (const tier of seed.properties.flatMap((property) => property.tiers)) {
      for (const locale of Object.keys(tier.name)) {
        expectScript(i18n.localize(tier.name, locale), locale, `${locale} ${tier.code}`);
      }
    }
  });
});
