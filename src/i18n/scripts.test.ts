import { describe, expect, it } from 'vitest';
import { buildPolicySnapshot } from '../cancellation/policy.ts';
import { ERROR_CODES } from '../core/errors.ts';
import { type IsoDate, LOCALES, type Locale, TIER_KINDS } from '../core/types.ts';
import { DECLINE_CODES } from '../payments/port.ts';
import { tierKindLabel } from './format.ts';
import { declineMessage, errorMessage } from './messages.ts';
import { renderPolicyText } from './policy-text.ts';

const LATIN = /\p{Script=Latin}/u;
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
// U+FFFD and the usual marks of UTF-8 read as Latin-1.
const BROKEN = /\uFFFD|Ã|â€|ï¼/u;
// Pairs of [simplified, traditional] used in the copy: zh-CN must not use the second, zh-TW not the first.
const HAN_PAIRS = [
  ['请', '請'],
  ['时', '時'],
  ['价', '價'],
  ['选', '選'],
  ['确', '確'],
  ['订', '訂'],
  ['过', '過'],
  ['无', '無'],
  ['费', '費'],
  ['将', '將'],
  ['总', '總'],
  ['间', '間'],
  ['数', '數'],
  ['码', '碼'],
  ['页', '頁'],
  ['开', '開'],
  ['发', '發'],
  ['处', '處'],
  ['银', '銀'],
  ['额', '額'],
  ['释', '釋'],
  ['预', '預'],
  ['验', '驗'],
  ['证', '證'],
  ['务', '務'],
  ['电', '電'],
  ['邮', '郵'],
  ['护', '護'],
  ['国', '國'],
  ['资', '資'],
  ['标', '標'],
  ['级', '級'],
  ['华', '華'],
  ['双', '雙'],
  ['问', '問'],
  ['题', '題'],
  ['联', '聯'],
  ['络', '絡'],
  ['余', '餘'],
  ['统', '統'],
  ['应', '應'],
  ['刷新', '重新整理'],
] as const;

function expectScript(text: string, locale: Locale, label: string): void {
  expect(text.trim(), label).not.toBe('');
  expect(text, label).not.toMatch(BROKEN);
  expect(text.normalize('NFC'), label).toBe(text);
  switch (locale) {
    case 'en':
      expect(text, label).toMatch(LATIN);
      for (const script of [HAN, KANA, HANGUL]) expect(text, label).not.toMatch(script);
      break;
    case 'ja':
      expect(text, label).toMatch(KANA);
      expect(text, label).not.toMatch(HANGUL);
      break;
    case 'zh-CN':
    case 'zh-TW': {
      expect(text, label).toMatch(HAN);
      expect(text, label).not.toMatch(KANA);
      expect(text, label).not.toMatch(HANGUL);
      const other = locale === 'zh-CN' ? 1 : 0;
      for (const pair of HAN_PAIRS)
        expect(text, `${label}: ${pair[other]}`).not.toContain(pair[other]);
      break;
    }
    case 'ko':
      expect(text, label).toMatch(HANGUL);
      expect(text, label).not.toMatch(KANA);
      expect(text, label).not.toMatch(HAN);
      break;
  }
}

describe('every locale is written in its own script, without broken characters', () => {
  it('error messages', () => {
    for (const locale of LOCALES) {
      for (const code of ERROR_CODES)
        expectScript(errorMessage(code, locale), locale, `${locale} ${code}`);
    }
  });

  it('decline messages', () => {
    for (const locale of LOCALES) {
      for (const code of DECLINE_CODES) {
        expectScript(declineMessage(code, locale), locale, `${locale} ${code}`);
      }
    }
  });

  it('policy text, refundable and non-refundable', () => {
    const base = { checkIn: '2028-03-01' as IsoDate, checkInTime: '15:00' };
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
          renderPolicyText(snapshot, locale),
          locale,
          `${locale} ${snapshot.policyCode}`,
        );
      }
    }
  });

  it('tier labels', () => {
    for (const locale of LOCALES) {
      for (const kind of TIER_KINDS)
        expectScript(tierKindLabel(kind, locale), locale, `${locale} ${kind}`);
    }
  });
});
