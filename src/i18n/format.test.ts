import { afterEach, describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { isCurrencyCode, minorUnitDigits, toDecimalString } from '../core/money.ts';
import type { IsoDate } from '../core/types.ts';
import {
  DEFAULT_ADDRESS_ORDER,
  formatAddress,
  formatDate,
  formatDateParts,
  formatDateTime,
  formatMoney,
  formatTime,
} from './format.ts';

const d = (value: string) => value as IsoDate;
const NBSP = '\u00a0';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof HotelError ? error.code : 'not a HotelError';
  }
  return undefined;
}

describe('minor units', () => {
  it('follows ISO 4217: JPY 0, USD 2, KWD 3, and 2 for the rest', () => {
    expect(minorUnitDigits('JPY')).toBe(0);
    expect(minorUnitDigits('KRW')).toBe(0);
    expect(minorUnitDigits('USD')).toBe(2);
    expect(minorUnitDigits('EUR')).toBe(2);
    expect(minorUnitDigits('KWD')).toBe(3);
    expect(minorUnitDigits('BHD')).toBe(3);
    // Where ICU's display digits differ from ISO 4217, the amounts follow ISO.
    expect(minorUnitDigits('IQD')).toBe(3);
    expect(minorUnitDigits('IDR')).toBe(2);
    expect(minorUnitDigits('HUF')).toBe(2);
  });

  it('has the ISO 4217 digits for every code Intl knows', () => {
    // Where ICU writes a currency with other digits than ISO 4217 lists; all others agree.
    const iso: Record<string, number> = {
      AFN: 2,
      ALL: 2,
      COP: 2,
      HUF: 2,
      IDR: 2,
      IQD: 3,
      IRR: 2,
      KPW: 2,
      LAK: 2,
      LBP: 2,
      MGA: 2,
      MMK: 2,
      PKR: 2,
      SLL: 2,
      SOS: 2,
      SYP: 2,
      YER: 2,
    };
    const icu = (code: string) =>
      new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
        .maximumFractionDigits;
    const codes = Intl.supportedValuesOf('currency').filter((code) => isCurrencyCode(code));
    expect(codes.length).toBeGreaterThan(150);
    for (const code of codes)
      expect([code, minorUnitDigits(code)]).toEqual([code, iso[code] ?? icu(code)]);
  });

  it('knows ISO codes in upper case only, not metals or made-up ones', () => {
    for (const code of ['JPY', 'USD', 'KWD', 'GBP', 'NPR', 'AUD'])
      expect(isCurrencyCode(code)).toBe(true);
    for (const code of ['jpy', 'XAU', 'XDR', 'ABC', 'EURO', '', 42]) {
      expect(isCurrencyCode(code)).toBe(false);
    }
    expect(() => minorUnitDigits('XAU')).toThrow(RangeError);
  });

  it('writes amounts as exact decimals in the currency', () => {
    expect(toDecimalString(12_345, 'USD')).toBe('123.45');
    expect(toDecimalString(5, 'USD')).toBe('0.05');
    expect(toDecimalString(12_345, 'JPY')).toBe('12345');
    expect(toDecimalString(-5, 'KWD')).toBe('-0.005');
    expect(toDecimalString(Number.MAX_SAFE_INTEGER, 'KWD')).toBe('9007199254740.991');
    expect(() => toDecimalString(1.5, 'USD')).toThrow(RangeError);
  });
});

describe('formatMoney', () => {
  it("shows minor units in the currency's own digits for the locale", () => {
    expect(formatMoney(1_234_567, 'JPY', 'en')).toBe('¥1,234,567');
    expect(formatMoney(1_234_567, 'JPY', 'ja')).toBe('￥1,234,567');
    expect(formatMoney(1_999, 'USD', 'en-US')).toBe('$19.99');
    expect(formatMoney(1_999, 'EUR', 'de')).toBe(`19,99${NBSP}€`);
    expect(formatMoney(1_234_567, 'KWD', 'en')).toBe(`KWD${NBSP}1,234.567`);
    expect(formatMoney(0, 'USD', 'en')).toBe('$0.00');
    expect(formatMoney(-150, 'USD', 'en')).toBe('-$1.50');
  });

  it('keeps ISO digits even where Intl would round, and every digit of a large amount', () => {
    expect(formatMoney(1_501, 'IQD', 'en')).toBe(`IQD${NBSP}1.501`);
    expect(formatMoney(150_000_050, 'IDR', 'id')).toBe(`Rp${NBSP}1.500.000,50`);
    expect(formatMoney(Number.MAX_SAFE_INTEGER, 'USD', 'en')).toBe('$90,071,992,547,409.91');
  });

  it('writes a whole amount without decimals where the currency is written so', () => {
    expect(formatMoney(1_500_000, 'IQD', 'en')).toBe(`IQD${NBSP}1,500`);
    expect(formatMoney(1_500, 'IQD', 'en')).toBe(`IQD${NBSP}1.500`);
    expect(formatMoney(150_000_000, 'IDR', 'id')).toBe(`Rp${NBSP}1.500.000`);
    expect(formatMoney(4_500_000, 'HUF', 'hu')).toBe(`45${NBSP}000${NBSP}Ft`);
    expect(formatMoney(32_000_000, 'COP', 'es-CO')).toBe(`$${NBSP}320.000`);
    // Where ISO and Intl agree, decimals stay: "$3,200.00", "¥12,345".
    expect(formatMoney(320_000, 'TWD', 'zh-TW')).toBe('$3,200.00');
    expect(formatMoney(300, 'USD', 'en')).toBe('$3.00');
  });

  it('takes Intl currencyDisplay, and refuses fractions and unknown currencies', () => {
    expect(formatMoney(1_999, 'USD', 'en', { currencyDisplay: 'name' })).toBe('19.99 US dollars');
    expect(formatMoney(12_345, 'JPY', 'ja', { currencyDisplay: 'name' })).toBe('12,345円');
    expect(() => formatMoney(10.5, 'USD', 'en')).toThrow(RangeError);
    expect(() => formatMoney(Number.NaN, 'JPY', 'ja')).toThrow(RangeError);
    expect(() => formatMoney(100, 'XYZ', 'en')).toThrow(RangeError);
  });
});

describe('formatDate', () => {
  it('writes 29 February 2028 with its weekday in any locale', () => {
    expect(formatDate(d('2028-02-29'), 'en')).toBe('Tue, Feb 29, 2028');
    expect(formatDate(d('2028-02-29'), 'en-GB')).toBe('Tue, 29 Feb 2028');
    expect(formatDate(d('2028-02-29'), 'ja')).toBe('2028年2月29日(火)');
    expect(formatDate(d('2028-02-29'), 'zh-CN')).toBe('2028年2月29日周二');
    expect(formatDate(d('2028-02-29'), 'zh-TW')).toBe('2028年2月29日週二');
    expect(formatDate(d('2028-02-29'), 'ko')).toBe('2028년 2월 29일 (화)');
    expect(formatDate(d('2028-02-29'), 'fr')).toBe('mar. 29 févr. 2028');
  });

  it('gets weekdays right across a year end and a common-year February', () => {
    expect(formatDate(d('2027-12-31'), 'en')).toBe('Fri, Dec 31, 2027');
    expect(formatDate(d('2028-01-01'), 'ja')).toBe('2028年1月1日(土)');
    expect(formatDate(d('2027-03-01'), 'en')).toBe('Mon, Mar 1, 2027');
  });

  it('refuses dates that do not exist', () => {
    expect(codeOf(() => formatDate(d('2027-02-29'), 'en'))).toBe('DATE_INVALID');
    expect(codeOf(() => formatDate(d('2028-02-30'), 'ja'))).toBe('DATE_INVALID');
    expect(codeOf(() => formatDateParts(d('2027-02-29'), 'en'))).toBe('DATE_INVALID');
  });

  it('takes Intl options over its defaults, never their zone', () => {
    expect(formatDate(d('2028-02-29'), 'en', { weekday: 'long', month: 'long' })).toBe(
      'Tuesday, February 29, 2028',
    );
    expect(formatDate(d('2028-02-29'), 'en', { weekday: undefined })).toBe('Feb 29, 2028');
    expect(formatDate(d('2028-02-29'), 'en', { timeZone: 'Pacific/Pago_Pago' })).toBe(
      'Tue, Feb 29, 2028',
    );
  });

  it('gives the same text in parts, so a site can keep the weekday whole', () => {
    for (const locale of ['en', 'ja', 'zh-CN', 'ko']) {
      const parts = formatDateParts(d('2028-02-29'), locale);
      expect(parts.map((part) => part.value).join('')).toBe(formatDate(d('2028-02-29'), locale));
    }
    const zh = formatDateParts(d('2028-02-29'), 'zh-CN');
    expect(zh.at(-1)).toEqual({ type: 'weekday', value: '周二' });
    expect(formatDateParts(d('2028-02-29'), 'ja', { weekday: 'long' })).toContainEqual({
      type: 'weekday',
      value: '火曜日',
    });
  });
});

describe('formatTime and formatDateTime', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('writes a wall time as the locale does, with no zone marker', () => {
    expect(formatTime('15:00', 'en')).toBe('3:00 PM');
    expect(formatTime('15:00', 'en-GB')).toBe('15:00');
    expect(formatTime('15:00', 'ja')).toBe('15:00');
    expect(codeOf(() => formatTime('24:00', 'en'))).toBe('TIME_INVALID');
    expect(codeOf(() => formatTime('3pm', 'ja'))).toBe('TIME_INVALID');
  });

  it('writes the 24-hour clock, or any other Intl option, when the caller asks', () => {
    const h23 = { hour: '2-digit', hourCycle: 'h23' } as const;
    for (const locale of ['en', 'ja', 'zh-TW', 'ko']) {
      expect(formatTime('15:00', locale, h23)).toBe('15:00');
      expect(formatTime('00:00', locale, h23)).toBe('00:00');
    }
    expect(formatTime('00:00', 'en')).toBe('12:00 AM');
    expect(formatTime('09:05', 'en-GB', { hour: '2-digit' })).toBe('09:05');
    expect(formatTime('15:00', 'en', { timeZone: 'Asia/Tokyo' })).toBe('3:00 PM');
  });

  it("shows an instant on the property's calendar, not UTC or the server's zone", () => {
    // 15:30 UTC on 28 February 2028.
    const instant = new Date('2028-02-28T15:30:00Z');
    for (const zone of ['America/Los_Angeles', 'UTC', 'Asia/Seoul']) {
      process.env.TZ = zone;
      expect(formatDateTime(instant, 'Asia/Tokyo', 'ja')).toBe('2028年2月29日(火) 0:30');
      expect(formatDateTime(instant, 'America/New_York', 'en')).toBe('Mon, Feb 28, 2028, 10:30 AM');
      expect(formatDateTime(instant, 'Europe/London', 'en-GB')).toBe('Mon, 28 Feb 2028, 15:30');
      expect(formatDateTime(instant, 'Asia/Kathmandu', 'en-GB')).toBe('Mon, 28 Feb 2028, 21:15');
      expect(formatDateTime(instant, 'Australia/Lord_Howe', 'en-GB')).toBe(
        'Tue, 29 Feb 2028, 2:30',
      );
    }
  });

  it('takes date and time options over its defaults, in the zone it is given', () => {
    const instant = new Date('2028-02-28T15:00:00Z');
    const options = {
      time: { hour: '2-digit', hourCycle: 'h23' },
      date: { weekday: 'long' },
    } as const;
    expect(formatDateTime(instant, 'Asia/Tokyo', 'en', options)).toBe(
      'Tuesday, Feb 29, 2028, 00:00',
    );
    expect(formatDateTime(instant, 'Asia/Tokyo', 'zh-TW', { time: options.time })).toBe(
      '2028年2月29日週二 00:00',
    );
    expect(
      formatDateTime(instant, 'Asia/Tokyo', 'en', { time: { timeZone: 'UTC' } as never }),
    ).toBe('Tue, Feb 29, 2028, 12:00 AM');
  });

  it('refuses an invalid instant or zone', () => {
    expect(() => formatDateTime(new Date('nope'), 'UTC', 'en')).toThrow(RangeError);
    expect(() => formatDateTime(new Date(0), 'Mars/Olympus', 'en')).toThrow(RangeError);
  });
});

describe('formatAddress', () => {
  const fells = {
    countryCode: 'GB',
    postalCode: 'EX1 1AA',
    administrativeArea: null,
    locality: 'Example Fells',
    addressLine1: '2 Example Lane',
    addressLine2: 'The Old Barn',
  };

  it('joins the parts in a neutral order and leaves out empty ones', () => {
    expect(formatAddress(fells)).toBe('2 Example Lane, The Old Barn, Example Fells, EX1 1AA');
    expect(formatAddress({ ...fells, addressLine2: null, postalCode: null })).toBe(
      '2 Example Lane, Example Fells',
    );
  });

  it("takes the site's order per country, and names the country in a locale", () => {
    const isle = {
      countryCode: 'JP',
      postalCode: '000-0000',
      administrativeArea: '見本県',
      locality: '見本市',
      addressLine1: '見本1-2-3',
      addressLine2: null,
    };
    expect(
      formatAddress(isle, {
        order: ['postalCode', 'administrativeArea', 'locality', 'addressLine1', 'addressLine2'],
        separator: ' ',
      }),
    ).toBe('000-0000 見本県 見本市 見本1-2-3');
    expect(formatAddress(fells, { order: [...DEFAULT_ADDRESS_ORDER, 'country'] })).toBe(
      '2 Example Lane, The Old Barn, Example Fells, EX1 1AA, United Kingdom',
    );
  });
});
