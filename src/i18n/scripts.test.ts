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
// Every character of the Chinese copy whose simplified and traditional forms differ, in the same
// order: zh-CN must use none of the traditional ones and zh-TW none of the simplified ones.
const SIMPLIFIED = [
  '误请检标栏该从历选择时间确须于数过线预订减暂这么远输写与护电',
  '邮国区码话号无临费级顺双价开资尝试当询释状态处变认总后内刚页',
  '绝银务响应结会复网络连个几钟让动读没访问权统现题余额对发验证',
  '笔并骤联机构钱准备随将论为华较圆',
].join('');
const TRADITIONAL = [
  '誤請檢標欄該從曆選擇時間確須於數過線預訂減暫這麼遠輸寫與護電',
  '郵國區碼話號無臨費級順雙價開資嘗試當詢釋狀態處變認總後內剛頁',
  '絕銀務響應結會複網絡連個幾鐘讓動讀沒訪問權統現題餘額對發驗證',
  '筆並驟聯機構錢準備隨將論為華較圓',
].join('');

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
      const foreign = [...(locale === 'zh-CN' ? TRADITIONAL : SIMPLIFIED)];
      expect(
        foreign.filter((char) => text.includes(char)),
        label,
      ).toEqual([]);
      break;
    }
    case 'ko':
      expect(text, label).toMatch(HANGUL);
      expect(text, label).not.toMatch(KANA);
      expect(text, label).not.toMatch(HAN);
      break;
  }
}

it('pairs each simplified character with its traditional form', () => {
  expect([...SIMPLIFIED]).toHaveLength([...TRADITIONAL].length);
  expect([...SIMPLIFIED].filter((char, i) => char === [...TRADITIONAL][i])).toEqual([]);
});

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
