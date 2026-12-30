import { describe, expect, it } from 'vitest';
import type { IsoDate, LocalizedText } from '../core/types.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { buildBookingMessagePayload, greetingName, type MessageSource } from './enqueue.ts';

const text = (en: string, ja: string, zhCN: string, zhTW: string, ko: string): LocalizedText => ({
  en,
  ja,
  zhCN,
  zhTW,
  ko,
});

const quote: PriceQuote = {
  version: 1,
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
      unitYen: 30_000,
      amountYen: 30_000,
      taxable: true,
    },
    {
      kind: 'room_night',
      code: 'room',
      name: null,
      date: '2028-02-29' as IsoDate,
      quantity: 1,
      unitYen: 30_000,
      amountYen: 30_000,
      taxable: true,
    },
    {
      kind: 'fee',
      code: 'cleaning',
      name: text('Cleaning fee', '清掃料', '清洁费', '清潔費', '청소비'),
      date: null,
      quantity: 1,
      unitYen: 3_000,
      amountYen: 3_000,
      taxable: true,
    },
    {
      kind: 'consumption_tax',
      code: 'consumption_tax',
      name: null,
      date: null,
      quantity: 1,
      unitYen: 6_300,
      amountYen: 6_300,
      taxable: false,
    },
  ],
  roomSubtotalYen: 60_000,
  feesYen: 3_000,
  taxableYen: 63_000,
  taxYen: 6_300,
  totalYen: 69_300,
  taxBasisPoints: 1000,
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
      paidYen: 69_300,
      cancellationFeeYen: null,
      ...overrides,
    },
    property: {
      name: text('Sea House', 'シーハウス', '海之屋', '海之屋', '씨 하우스'),
      postalCode: '904-0115',
      prefecture: '沖縄県',
      municipality: '中頭郡北谷町',
      streetAddress: '美浜1-1',
      building: 'A棟',
      romanizedAddress: '1-1 Mihama, Chatan, Okinawa',
      checkInTime: '15:00',
      checkOutTime: '11:00',
    },
    roomTypeName: text('Double King', 'ダブルキング', '双大床', '雙大床', '더블 킹'),
  };
}

describe('buildBookingMessagePayload', () => {
  it('names each fee, the property and the room in the booking locale and keeps the totals', () => {
    const payload = buildBookingMessagePayload('booking_confirmation', source());
    expect(payload.lines.map((line) => line.name)).toEqual([null, null, '청소비', null]);
    expect(payload.lines[2]).toEqual({
      kind: 'fee',
      code: 'cleaning',
      name: '청소비',
      date: null,
      quantity: 1,
      unitYen: 3_000,
      amountYen: 3_000,
    });
    expect(payload).toMatchObject({
      version: 1,
      bookingId: 'b1',
      reference: 'ABCDE12345',
      status: 'confirmed',
      locale: 'ko',
      guestName: '김민준',
      propertyName: '씨 하우스',
      propertyAddress: '1-1 Mihama, Chatan, Okinawa',
      roomTypeName: '더블 킹',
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
      roomSubtotalYen: 60_000,
      feesYen: 3_000,
      taxYen: 6_300,
      totalYen: 69_300,
      policyText: '정책',
      cancellationFeeYen: null,
      refundYen: null,
    });
  });

  it('gives Japanese and Chinese readers the Japanese address', () => {
    const ja = buildBookingMessagePayload('booking_confirmation', source({ locale: 'ja' }));
    expect(ja.propertyAddress).toBe('〒904-0115 沖縄県中頭郡北谷町美浜1-1 A棟');
    expect(ja.lines[2]?.name).toBe('清掃料');
    expect(
      buildBookingMessagePayload('booking_confirmation', source({ locale: 'zh-TW' })),
    ).toMatchObject({ propertyName: '海之屋', roomTypeName: '雙大床' });
    expect(
      buildBookingMessagePayload('booking_confirmation', source({ locale: 'zh-CN' })).lines[2]
        ?.name,
    ).toBe('清洁费');
  });

  it('states the fee kept and the refund on a cancellation', () => {
    const payload = buildBookingMessagePayload(
      'booking_cancellation',
      source({ status: 'cancelled', cancellationFeeYen: 34_650, locale: 'en' }),
    );
    expect(payload.cancellationFeeYen).toBe(34_650);
    expect(payload.refundYen).toBe(34_650);
    expect(payload.lines[2]?.name).toBe('Cleaning fee');
    const unpaid = buildBookingMessagePayload(
      'booking_cancellation',
      source({ status: 'cancelled', cancellationFeeYen: 0, paidYen: 0 }),
    );
    expect(unpaid).toMatchObject({ cancellationFeeYen: 0, refundYen: 0 });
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
