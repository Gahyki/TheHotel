import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type { IsoDate } from '../core/types.ts';
import {
  addDays,
  assertBookableStay,
  daysInMonth,
  eachNight,
  hotelLocalToInstant,
  hoursBetween,
  instantToHotelLocal,
  isIsoDate,
  isLeapYear,
  nextLeapDay,
  nightsBetween,
  parseIsoDate,
  parseLocalTime,
  parseStay,
  todayInHotelZone,
} from './calendar.ts';

const d = (value: string) => value as IsoDate;

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof HotelError ? error.code : 'not a HotelError';
  }
  return undefined;
}

describe('calendar dates', () => {
  it('accepts 29 February only in leap years', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2000-02-29')).toBe(true);
    expect(isIsoDate('2027-02-29')).toBe(false);
    expect(isIsoDate('2100-02-29')).toBe(false);
  });

  it('knows leap years by the Gregorian rules and February has 29 days only in them', () => {
    expect([2028, 2027, 2100, 2000, 2032].map(isLeapYear)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);
    expect([2028, 2027, 2100, 2000].map((year) => daysInMonth(year, 2))).toEqual([29, 28, 28, 29]);
    expect(daysInMonth(2027, 12)).toBe(31);
    expect(parseIsoDate('2028-02-29')).toBe('2028-02-29');
    expect(codeOf(() => parseIsoDate('2027-02-29', 'checkIn'))).toBe('DATE_INVALID');
  });

  it('parses HH:MM wall times and measures signed hours between instants', () => {
    expect(parseLocalTime('00:30')).toBe('00:30');
    for (const value of ['24:00', '9:00', '15:60', '']) {
      expect(codeOf(() => parseLocalTime(value))).toBe('TIME_INVALID');
    }
    const checkIn = new Date('2028-03-01T15:00:00+09:00');
    expect(hoursBetween(new Date('2028-02-28T15:00:00+09:00'), checkIn)).toBe(48);
    expect(hoursBetween(checkIn, new Date('2028-03-01T13:00:00+09:00'))).toBe(-2);
  });

  it('rejects malformed or impossible dates', () => {
    for (const value of [
      '2028-2-29',
      '2028-02-30',
      '2028-13-01',
      '2028-02-29T00:00',
      '',
      20280229,
    ]) {
      expect(isIsoDate(value)).toBe(false);
    }
  });

  it('counts nights across February in leap and common years', () => {
    expect(nightsBetween(d('2028-02-27'), d('2028-03-02'))).toBe(4);
    expect(nightsBetween(d('2027-02-27'), d('2027-03-02'))).toBe(3);
    expect(eachNight({ checkIn: d('2028-02-28'), checkOut: d('2028-03-01') })).toEqual([
      '2028-02-28',
      '2028-02-29',
    ]);
  });

  it('crosses month and year boundaries without inventing dates', () => {
    expect(addDays(d('2027-12-31'), 1)).toBe('2028-01-01');
    expect(addDays(d('2028-02-28'), 1)).toBe('2028-02-29');
    expect(addDays(d('2027-02-28'), 1)).toBe('2027-03-01');
    expect(addDays(d('2028-03-01'), -1)).toBe('2028-02-29');
  });

  it('finds the next 29 February on or after a date', () => {
    expect(nextLeapDay(d('2026-12-29'))).toBe('2028-02-29');
    expect(nextLeapDay(d('2028-02-28'))).toBe('2028-02-29');
    expect(nextLeapDay(d('2028-02-29'))).toBe('2028-02-29');
    expect(nextLeapDay(d('2028-03-01'))).toBe('2032-02-29');
    expect(nextLeapDay(d('2096-03-01'))).toBe('2104-02-29');
  });

  it('rejects check-out on or before check-in', () => {
    expect(codeOf(() => parseStay({ checkIn: '2028-03-02', checkOut: '2028-03-01' }))).toBe(
      'STAY_CHECKOUT_NOT_AFTER_CHECKIN',
    );
    expect(codeOf(() => parseStay({ checkIn: '2028-03-02', checkOut: '2028-03-02' }))).toBe(
      'STAY_CHECKOUT_NOT_AFTER_CHECKIN',
    );
    expect(codeOf(() => parseStay({ checkIn: '2027-02-29', checkOut: '2027-03-02' }))).toBe(
      'DATE_INVALID',
    );
  });
});

describe('Asia/Tokyo time', () => {
  it('uses the Tokyo date, not the UTC date', () => {
    expect(todayInHotelZone(new Date('2028-02-28T15:30:00Z'))).toBe('2028-02-29');
    expect(todayInHotelZone(new Date('2028-02-28T14:59:59Z'))).toBe('2028-02-28');
  });

  it('converts hotel wall time to an instant and back', () => {
    const checkInAt = hotelLocalToInstant(d('2028-02-29'), '15:00');
    expect(checkInAt.toISOString()).toBe('2028-02-29T06:00:00.000Z');
    expect(instantToHotelLocal(checkInAt)).toEqual({ date: '2028-02-29', time: '15:00' });
  });

  it('allows same-day check-in and rejects yesterday', () => {
    const now = new Date('2028-02-29T14:00:00Z');
    const settings = DEFAULT_SETTINGS;
    expect(() =>
      assertBookableStay(
        { checkIn: d('2028-02-29'), checkOut: d('2028-03-01') },
        { now, settings },
      ),
    ).not.toThrow();
    expect(
      codeOf(() =>
        assertBookableStay(
          { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
          { now, settings },
        ),
      ),
    ).toBe('STAY_IN_PAST');
  });

  it('with the default settings, books a stay across 29 February 2028 from late December 2026', () => {
    const now = new Date('2026-12-29T03:00:00Z');
    const leapStay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') };
    expect(() => assertBookableStay(leapStay, { now, settings: DEFAULT_SETTINGS })).not.toThrow();
    expect(
      codeOf(() =>
        assertBookableStay(
          {
            checkIn: addDays(d('2026-12-29'), DEFAULT_SETTINGS.bookingHorizonDays + 1),
            checkOut: addDays(d('2026-12-29'), DEFAULT_SETTINGS.bookingHorizonDays + 2),
          },
          { now, settings: DEFAULT_SETTINGS },
        ),
      ),
    ).toBe('STAY_TOO_FAR_AHEAD');
  });

  it('allows exactly maxStayNights and a check-in on the last day of the horizon, not one more', () => {
    const now = new Date('2026-12-29T03:00:00Z');
    const today = d('2026-12-29');
    const settings = DEFAULT_SETTINGS;
    const stay = (from: number, nights: number) => ({
      checkIn: addDays(today, from),
      checkOut: addDays(today, from + nights),
    });
    const check = (from: number, nights: number) =>
      codeOf(() => assertBookableStay(stay(from, nights), { now, settings }));
    expect(check(0, settings.maxStayNights)).toBeUndefined();
    expect(check(0, settings.maxStayNights + 1)).toBe('STAY_TOO_LONG');
    expect(check(settings.bookingHorizonDays, 1)).toBeUndefined();
    expect(stay(settings.bookingHorizonDays, 1).checkIn).toBe('2028-06-21');
    expect(check(settings.bookingHorizonDays + 1, 1)).toBe('STAY_TOO_FAR_AHEAD');
  });
});
