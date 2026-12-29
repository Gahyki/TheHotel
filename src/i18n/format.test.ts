import { afterEach, describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { type IsoDate, LOCALES, type Locale, TIER_KINDS, type TierKind } from '../core/types.ts';
import {
  formatHotelDate,
  formatHotelDateTime,
  formatHotelTime,
  formatYen,
  tierKindLabel,
} from './format.ts';

const d = (value: string) => value as IsoDate;

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof HotelError ? error.code : 'not a HotelError';
  }
  return undefined;
}

describe('formatYen', () => {
  it('names the yen in every locale, with thousands separators and no decimals', () => {
    const expected: Record<Locale, string> = {
      en: '¥1,234,567',
      ja: '1,234,567円',
      'zh-CN': '1,234,567日元',
      'zh-TW': '1,234,567日圓',
      ko: '1,234,567엔',
    };
    for (const locale of LOCALES) expect(formatYen(1_234_567, locale)).toBe(expected[locale]);
  });

  it('groups digits only where they need it', () => {
    expect(formatYen(0, 'en')).toBe('¥0');
    expect(formatYen(999, 'en')).toBe('¥999');
    expect(formatYen(1_000, 'en')).toBe('¥1,000');
    expect(formatYen(100_000, 'ja')).toBe('100,000円');
    expect(formatYen(-1_500, 'en')).toBe('-¥1,500');
    expect(formatYen(-1_500, 'ko')).toBe('-1,500엔');
  });

  it('refuses amounts that are not integer yen', () => {
    expect(() => formatYen(10.5, 'en')).toThrow(RangeError);
    expect(() => formatYen(Number.NaN, 'ja')).toThrow(RangeError);
  });
});

describe('unknown locales', () => {
  it('fall back to English in every formatter', () => {
    const instant = new Date('2028-02-28T15:30:00Z');
    for (const locale of ['fr', 'toString'] as unknown as Locale[]) {
      expect(formatYen(1_000, locale)).toBe('¥1,000');
      expect(formatHotelDate(d('2028-02-29'), locale)).toBe('Tue, Feb 29, 2028');
      expect(formatHotelDateTime(instant, locale)).toBe('Tue, Feb 29, 2028, 00:30 JST');
      expect(tierKindLabel('double_king', locale)).toBe('Double King');
    }
  });
});

describe('formatHotelDate', () => {
  it('writes 29 February 2028 with its weekday in every locale', () => {
    const expected: Record<Locale, string> = {
      en: 'Tue, Feb 29, 2028',
      ja: '2028年2月29日(火)',
      'zh-CN': '2028年2月29日（周二）',
      'zh-TW': '2028年2月29日（週二）',
      ko: '2028년 2월 29일 (화)',
    };
    for (const locale of LOCALES) {
      expect(formatHotelDate(d('2028-02-29'), locale)).toBe(expected[locale]);
    }
  });

  it('gets weekdays right across a year end and a common-year February', () => {
    expect(formatHotelDate(d('2027-12-31'), 'en')).toBe('Fri, Dec 31, 2027');
    expect(formatHotelDate(d('2028-01-01'), 'ja')).toBe('2028年1月1日(土)');
    expect(formatHotelDate(d('2027-03-01'), 'en')).toBe('Mon, Mar 1, 2027');
    expect(formatHotelDate(d('2028-03-05'), 'ko')).toBe('2028년 3월 5일 (일)');
  });

  it('refuses dates that do not exist', () => {
    expect(codeOf(() => formatHotelDate(d('2027-02-29'), 'en'))).toBe('DATE_INVALID');
    expect(codeOf(() => formatHotelDate(d('2028-02-30'), 'ja'))).toBe('DATE_INVALID');
  });
});

describe('formatHotelTime and formatHotelDateTime', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('marks times as JST, 24-hour', () => {
    for (const locale of LOCALES) expect(formatHotelTime('15:00', locale)).toBe('15:00 JST');
    expect(formatHotelTime('09:05', 'en')).toBe('09:05 JST');
    expect(codeOf(() => formatHotelTime('24:00', 'en'))).toBe('TIME_INVALID');
    expect(codeOf(() => formatHotelTime('3pm', 'ja'))).toBe('TIME_INVALID');
  });

  it('shows an instant on the Asia/Tokyo calendar, not UTC or the local zone', () => {
    // 15:30 UTC on 28 February is 00:30 on 29 February in Japan.
    const instant = new Date('2028-02-28T15:30:00Z');
    const expected: Record<Locale, string> = {
      en: 'Tue, Feb 29, 2028, 00:30 JST',
      ja: '2028年2月29日(火) 00:30 JST',
      'zh-CN': '2028年2月29日（周二）00:30 JST',
      'zh-TW': '2028年2月29日（週二）00:30 JST',
      ko: '2028년 2월 29일 (화) 00:30 JST',
    };
    for (const zone of ['America/Los_Angeles', 'UTC', 'Asia/Seoul']) {
      process.env.TZ = zone;
      for (const locale of LOCALES)
        expect(formatHotelDateTime(instant, locale)).toBe(expected[locale]);
    }
  });

  it('refuses an invalid instant', () => {
    expect(() => formatHotelDateTime(new Date('nope'), 'en')).toThrow(RangeError);
  });
});

describe('tierKindLabel', () => {
  it('labels every class in every locale, with Double King translated', () => {
    const expected: Record<TierKind, Record<Locale, string>> = {
      double_king: {
        en: 'Double King',
        ja: 'ダブルキング',
        'zh-CN': '双特大床房',
        'zh-TW': '雙特大床房',
        ko: '더블 킹',
      },
      suite: { en: 'Suite', ja: 'スイート', 'zh-CN': '套房', 'zh-TW': '套房', ko: '스위트' },
      deluxe: {
        en: 'Deluxe',
        ja: 'デラックス',
        'zh-CN': '豪华房',
        'zh-TW': '豪華房',
        ko: '디럭스',
      },
      superior: {
        en: 'Superior',
        ja: 'スーペリア',
        'zh-CN': '高级房',
        'zh-TW': '高級房',
        ko: '슈페리어',
      },
      standard: {
        en: 'Standard',
        ja: 'スタンダード',
        'zh-CN': '标准房',
        'zh-TW': '標準房',
        ko: '스탠다드',
      },
    };
    for (const kind of TIER_KINDS) {
      for (const locale of LOCALES)
        expect(tierKindLabel(kind, locale)).toBe(expected[kind][locale]);
    }
  });

  it('gives each class its own label in each locale', () => {
    for (const locale of LOCALES) {
      const labels = TIER_KINDS.map((kind) => tierKindLabel(kind, locale));
      expect(new Set(labels).size).toBe(TIER_KINDS.length);
    }
  });

  it('refuses an unknown class', () => {
    expect(() => tierKindLabel('penthouse' as TierKind, 'en')).toThrow(RangeError);
    expect(() => tierKindLabel('toString' as TierKind, 'en')).toThrow(RangeError);
  });
});
