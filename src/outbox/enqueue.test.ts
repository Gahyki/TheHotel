import { describe, expect, it } from 'vitest';
import type { IsoDate, LocalizedText, PropertyAddress } from '../core/types.ts';
import { formatAddress } from '../i18n/format.ts';
import { createI18n } from '../i18n/i18n.ts';
import type { PriceQuote } from '../pricing/types.ts';
import {
  addressFor,
  buildBookingMessagePayload,
  greetingName,
  type MessageSource,
} from './enqueue.ts';

const text = (en: string, ja: string, hans: string, hant: string, ko: string): LocalizedText => ({
  en,
  ja,
  'zh-CN': hans,
  'zh-TW': hant,
  ko,
});
const i18n = createI18n({ locales: ['en', 'ja', 'zh-CN', 'zh-TW', 'ko'], defaultLocale: 'ja' });
const TAX = text('Tax', '税', '税', '稅', '세금');

const quote: PriceQuote = {
  version: 2,
  currency: 'JPY',
  nights: 2,
  rooms: 1,
  lines: [
    {
      kind: 'room_night',
      code: 'room',
      name: null,
      date: '2028-02-28' as IsoDate,
      quantity: 1,
      unitAmount: 30_000,
      amount: 30_000,
      taxable: true,
    },
    {
      kind: 'room_night',
      code: 'room',
      name: null,
      date: '2028-02-29' as IsoDate,
      quantity: 1,
      unitAmount: 30_000,
      amount: 30_000,
      taxable: true,
    },
    {
      kind: 'fee',
      code: 'cleaning',
      name: text('Cleaning fee', '清掃料', '清洁费', '清潔費', '청소비'),
      date: null,
      quantity: 1,
      unitAmount: 3_000,
      amount: 3_000,
      taxable: true,
    },
    {
      kind: 'tax',
      code: 'tax',
      name: TAX,
      date: null,
      quantity: 1,
      unitAmount: 6_300,
      amount: 6_300,
      taxable: false,
    },
  ],
  roomSubtotal: 60_000,
  feeTotal: 3_000,
  taxableAmount: 63_000,
  taxAmount: 6_300,
  total: 69_300,
  taxName: TAX,
  taxBasisPoints: 1000,
  taxIncluded: false,
  taxRounding: 'floor',
};

function source(overrides: Partial<MessageSource['booking']> = {}): MessageSource {
  return {
    booking: {
      id: 'b1',
      reference: 'ABCDE12345',
      status: 'confirmed',
      locale: 'ko',
      guestGivenName: '민준',
      guestFamilyName: '김',
      guestGivenNameLatin: 'Minjun',
      guestFamilyNameLatin: 'Kim',
      checkIn: '2028-02-28' as IsoDate,
      checkOut: '2028-03-01' as IsoDate,
      nights: 2,
      rooms: 1,
      adults: 2,
      children: 1,
      quote,
      policyText: '정책',
      paidAmount: 69_300,
      cancellationFee: null,
      ...overrides,
    },
    property: {
      name: text('Sea House', 'シーハウス', '海之屋', '海之屋', '씨 하우스'),
      address: {
        countryCode: 'JP',
        postalCode: '000-0000',
        administrativeArea: '見本県',
        locality: '見本市',
        addressLine1: '見本1-1',
        addressLine2: 'A棟',
        forms: { en: '1-1 Mihon, Example City, Example Prefecture 000-0000' },
      },
      timezone: 'Asia/Tokyo',
      checkInTime: '15:00',
      checkOutTime: '11:00',
    },
    roomTypeName: text('Garden Room', 'ガーデンルーム', '花园房', '花園房', '가든 룸'),
  };
}

describe('buildBookingMessagePayload', () => {
  it('names each fee, the property and the room in the booking locale and keeps the totals', () => {
    const payload = buildBookingMessagePayload('booking_confirmation', source(), i18n);
    expect(payload.lines.map((line) => line.name)).toEqual([null, null, '청소비', '세금']);
    expect(payload.lines[2]).toEqual({
      kind: 'fee',
      code: 'cleaning',
      name: '청소비',
      date: null,
      quantity: 1,
      unitAmount: 3_000,
      amount: 3_000,
    });
    expect(payload).toMatchObject({
      version: 2,
      bookingId: 'b1',
      reference: 'ABCDE12345',
      status: 'confirmed',
      locale: 'ko',
      guestName: '김민준',
      propertyName: '씨 하우스',
      propertyAddress: '見本1-1, A棟, 見本市, 見本県, 000-0000',
      roomTypeName: '가든 룸',
      checkIn: '2028-02-28',
      checkOut: '2028-03-01',
      checkInTime: '15:00',
      checkOutTime: '11:00',
      timezone: 'Asia/Tokyo',
      nights: 2,
      rooms: 1,
      adults: 2,
      children: 1,
      currency: 'JPY',
      roomSubtotal: 60_000,
      feeTotal: 3_000,
      taxAmount: 6_300,
      taxIncluded: false,
      total: 69_300,
      policyText: '정책',
      cancellationFee: null,
      refundAmount: null,
    });
  });

  it("gives a reader the property's form of the address in their language, else the address", () => {
    const build = (locale: string) =>
      buildBookingMessagePayload('booking_confirmation', source({ locale }), i18n);
    expect(build('en').propertyAddress).toBe(
      '1-1 Mihon, Example City, Example Prefecture 000-0000',
    );
    expect(build('ja').propertyAddress).toBe('見本1-1, A棟, 見本市, 見本県, 000-0000');
    expect(build('ja').lines[2]?.name).toBe('清掃料');
    expect(build('zh-TW')).toMatchObject({ propertyName: '海之屋', roomTypeName: '花園房' });
    expect(build('zh-CN').lines[2]?.name).toBe('清洁费');
    const address = source().property.address;
    expect(addressFor(address, 'en-GB', i18n)).toBe(addressFor(address, 'en', i18n));
    expect(addressFor({ ...address, forms: null }, 'en', i18n)).toBe(
      '見本1-1, A棟, 見本市, 見本県, 000-0000',
    );
  });

  it("writes the address by the site's formatter where the property has no form for the language", () => {
    const largestFirst = (address: PropertyAddress, locale: string) =>
      `${locale}: ${formatAddress(address, {
        order: ['postalCode', 'administrativeArea', 'locality', 'addressLine1', 'addressLine2'],
        separator: ' ',
      })}`;
    const build = (locale: string) =>
      buildBookingMessagePayload('booking_confirmation', source({ locale }), i18n, largestFirst)
        .propertyAddress;
    // The property's own form for English comes first; Japanese has none, so the site's order.
    expect(build('en')).toBe('1-1 Mihon, Example City, Example Prefecture 000-0000');
    expect(build('ja')).toBe('ja: 000-0000 見本県 見本市 見本1-1 A棟');
    const address = source().property.address;
    expect(addressFor(address, 'ko', i18n, largestFirst)).toBe(
      'ko: 000-0000 見本県 見本市 見本1-1 A棟',
    );
    expect(addressFor(address, 'ko', i18n, null)).toBe('見本1-1, A棟, 見本市, 見本県, 000-0000');
    // A formatter that throws or gives no text never stops the email: the neutral order instead.
    const broken = [
      () => {
        throw new Error('site formatter bug');
      },
      () => '  ',
      () => 42 as unknown as string,
    ];
    for (const format of broken) {
      expect(addressFor(address, 'ko', i18n, format)).toBe(
        '見本1-1, A棟, 見本市, 見本県, 000-0000',
      );
    }
  });

  it('states the fee kept and the refund on a cancellation', () => {
    const payload = buildBookingMessagePayload(
      'booking_cancellation',
      source({ status: 'cancelled', cancellationFee: 34_650, locale: 'en' }),
      i18n,
    );
    expect(payload.cancellationFee).toBe(34_650);
    expect(payload.refundAmount).toBe(34_650);
    expect(payload.lines[2]?.name).toBe('Cleaning fee');
    const unpaid = buildBookingMessagePayload(
      'booking_cancellation',
      source({ status: 'cancelled', cancellationFee: 0, paidAmount: 0 }),
      i18n,
    );
    expect(unpaid).toMatchObject({ cancellationFee: 0, refundAmount: 0 });
  });
});

describe('greetingName', () => {
  it('puts the family name first only for names written in Han, kana and Hangul', () => {
    const name = (guestGivenName: string, guestFamilyName: string) =>
      greetingName(source({ guestGivenName, guestFamilyName }).booking);
    expect(greetingName(source().booking)).toBe('김민준');
    expect(name('太郎', '山田')).toBe('山田太郎');
    expect(name('はなこ', 'さとう')).toBe('さとうはなこ');
    expect(name('はなこ', '山田')).toBe('山田はなこ');
    expect(name('エミ', '田中')).toBe('田中エミ');
    expect(name('ユーリ', '佐々木')).toBe('佐々木ユーリ');
    expect(name('Emi', '田中')).toBe('Emi 田中');
    expect(name('Anna', 'Müller')).toBe('Anna Müller');
    expect(name('Иван', 'Иванов')).toBe('Иван Иванов');
    expect(name('สมชาย', 'ใจดี')).toBe('สมชาย ใจดี');
    expect(name('Νίκος', 'Παπαδόπουλος')).toBe('Νίκος Παπαδόπουλος');
  });
});
