import { Temporal } from 'temporal-polyfill';
import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type { IsoDate } from '../core/types.ts';
import {
  addDays,
  assertBookableStay,
  daysInMonth,
  eachNight,
  hoursBetween,
  instantToLocal,
  isIsoDate,
  isLeapYear,
  isTimeZone,
  localToInstant,
  nextLeapDay,
  nightsBetween,
  parseIsoDate,
  parseLocalTime,
  parseStay,
  parseTimeZone,
  todayInZone,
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

const ZONES = [
  'Asia/Tokyo',
  'America/New_York',
  'Europe/London',
  'Australia/Lord_Howe',
  'Asia/Kathmandu',
] as const;

describe('time zones', () => {
  it('knows IANA names, and not offsets or made-up zones', () => {
    for (const zone of [...ZONES, 'UTC', 'Etc/GMT-12']) expect(isTimeZone(zone)).toBe(true);
    for (const zone of ['+05:30', 'Mars/Olympus', '', 'Asia/', 42, null]) {
      expect(isTimeZone(zone)).toBe(false);
    }
    expect(parseTimeZone('asia/tokyo')).toBe('Asia/Tokyo');
    expect(codeOf(() => parseTimeZone('XYZ+9'))).toBe('VALIDATION_FAILED');
  });

  it("uses each zone's own date for one instant, not the UTC date", () => {
    const now = new Date('2028-02-28T15:30:00Z');
    expect(ZONES.map((zone) => todayInZone(now, zone))).toEqual([
      '2028-02-29', // +09:00
      '2028-02-28', // -05:00
      '2028-02-28', // +00:00
      '2028-02-29', // +11:00 (summer)
      '2028-02-28', // +05:45
    ]);
    expect(todayInZone(new Date('2028-02-28T14:59:59Z'), 'Asia/Tokyo')).toBe('2028-02-28');
    expect(todayInZone(new Date('2028-02-28T18:14:59Z'), 'Asia/Kathmandu')).toBe('2028-02-28');
    expect(todayInZone(new Date('2028-02-28T18:15:00Z'), 'Asia/Kathmandu')).toBe('2028-02-29');
  });

  it('turns a local wall time into an instant and back, with odd and seasonal offsets', () => {
    const at = (date: string, time: string, zone: string) =>
      localToInstant(d(date), time, zone).toISOString();
    expect(at('2028-02-29', '15:00', 'Asia/Tokyo')).toBe('2028-02-29T06:00:00.000Z');
    expect(at('2028-02-29', '15:00', 'Asia/Kathmandu')).toBe('2028-02-29T09:15:00.000Z');
    expect(at('2028-02-29', '15:00', 'Australia/Lord_Howe')).toBe('2028-02-29T04:00:00.000Z');
    expect(at('2028-07-01', '15:00', 'Australia/Lord_Howe')).toBe('2028-07-01T04:30:00.000Z');
    expect(at('2028-07-01', '15:00', 'America/New_York')).toBe('2028-07-01T19:00:00.000Z');
    expect(at('2028-01-15', '15:00', 'America/New_York')).toBe('2028-01-15T20:00:00.000Z');
    for (const zone of ZONES) {
      const checkInAt = localToInstant(d('2028-02-29'), '15:00', zone);
      expect(instantToLocal(checkInAt, zone)).toEqual({ date: '2028-02-29', time: '15:00' });
    }
  });

  it('moves a time the clocks skip forward by the gap, and takes the first of a time that repeats', () => {
    const at = (date: string, time: string, zone: string) =>
      localToInstant(d(date), time, zone).toISOString();
    // Clocks go forward: 02:30 New York, 01:30 London and 02:15 Lord Howe (a 30-minute change)
    // do not exist.
    expect(at('2028-03-12', '02:30', 'America/New_York')).toBe('2028-03-12T07:30:00.000Z');
    expect(instantToLocal(new Date('2028-03-12T07:30:00.000Z'), 'America/New_York').time).toBe(
      '03:30',
    );
    expect(at('2028-03-26', '01:30', 'Europe/London')).toBe('2028-03-26T01:30:00.000Z');
    expect(at('2028-10-01', '02:15', 'Australia/Lord_Howe')).toBe('2028-09-30T15:45:00.000Z');
    // Clocks go back: 01:30 happens twice; the first one, before the change, is meant.
    expect(at('2028-11-05', '01:30', 'America/New_York')).toBe('2028-11-05T05:30:00.000Z');
    expect(at('2028-10-29', '01:30', 'Europe/London')).toBe('2028-10-29T00:30:00.000Z');
    expect(at('2028-04-02', '01:45', 'Australia/Lord_Howe')).toBe('2028-04-01T14:45:00.000Z');
  });

  it("agrees with Temporal's compatible rule for every quarter hour of every change day", () => {
    const changeDays: Record<string, string[]> = {
      'America/New_York': ['2028-03-12', '2028-11-05'],
      'Europe/London': ['2028-03-26', '2028-10-29'],
      'Australia/Lord_Howe': ['2028-04-02', '2028-10-01'],
      'Asia/Tokyo': ['2028-02-29'],
      'Asia/Kathmandu': ['2028-02-29'],
    };
    for (const [zone, days] of Object.entries(changeDays)) {
      for (const day of days) {
        for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
          const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
          const expected = Temporal.PlainDateTime.from(`${day}T${time}`)
            .toZonedDateTime(zone, { disambiguation: 'compatible' })
            .toInstant().epochMilliseconds;
          expect([zone, day, time, localToInstant(d(day), time, zone).getTime()]).toEqual([
            zone,
            day,
            time,
            expected,
          ]);
        }
      }
    }
  });

  it('counts nights by calendar date, also over a night the clocks change', () => {
    const stay = { checkIn: d('2028-03-11'), checkOut: d('2028-03-13') };
    expect(eachNight(stay)).toEqual(['2028-03-11', '2028-03-12']);
    expect(nightsBetween(stay.checkIn, stay.checkOut)).toBe(2);
    const hours = hoursBetween(
      localToInstant(stay.checkIn, '15:00', 'America/New_York'),
      localToInstant(stay.checkOut, '15:00', 'America/New_York'),
    );
    expect(hours).toBe(47);
  });

  it("allows same-day check-in and rejects yesterday, by the property's own day", () => {
    // 13:00 on 29 February in Tokyo is 23:00 on 28 February in New York.
    const now = new Date('2028-02-29T04:00:00Z');
    const settings = DEFAULT_SETTINGS;
    const check = (checkIn: string, timeZone: string) =>
      codeOf(() =>
        assertBookableStay(
          { checkIn: d(checkIn), checkOut: d('2028-03-02') },
          {
            now,
            timeZone,
            settings,
          },
        ),
      );
    expect(check('2028-02-29', 'Asia/Tokyo')).toBeUndefined();
    expect(check('2028-02-28', 'Asia/Tokyo')).toBe('STAY_IN_PAST');
    expect(check('2028-02-28', 'America/New_York')).toBeUndefined();
    expect(check('2028-02-27', 'America/New_York')).toBe('STAY_IN_PAST');
    expect(check('2028-02-28', 'Asia/Kathmandu')).toBe('STAY_IN_PAST');
  });

  it('with the default settings, books a stay across 29 February 2028 from late December 2026', () => {
    const now = new Date('2026-12-29T03:00:00Z');
    const leapStay = { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') };
    for (const timeZone of ZONES) {
      expect(() =>
        assertBookableStay(leapStay, { now, timeZone, settings: DEFAULT_SETTINGS }),
      ).not.toThrow();
    }
    expect(
      codeOf(() =>
        assertBookableStay(
          {
            checkIn: addDays(d('2026-12-29'), DEFAULT_SETTINGS.bookingHorizonDays + 1),
            checkOut: addDays(d('2026-12-29'), DEFAULT_SETTINGS.bookingHorizonDays + 2),
          },
          { now, timeZone: 'Asia/Tokyo', settings: DEFAULT_SETTINGS },
        ),
      ),
    ).toBe('STAY_TOO_FAR_AHEAD');
  });

  it("allows exactly maxStayNights and a check-in on the horizon's last day, in each zone's days", () => {
    // 03:00Z on 29 December: 12:00 in Tokyo, 22:00 on the 28th in New York.
    const now = new Date('2026-12-29T03:00:00Z');
    const settings = DEFAULT_SETTINGS;
    for (const [timeZone, today] of [
      ['Asia/Tokyo', d('2026-12-29')],
      ['America/New_York', d('2026-12-28')],
    ] as const) {
      const stay = (from: number, nights: number) => ({
        checkIn: addDays(today, from),
        checkOut: addDays(today, from + nights),
      });
      const check = (from: number, nights: number) =>
        codeOf(() => assertBookableStay(stay(from, nights), { now, timeZone, settings }));
      expect(check(0, settings.maxStayNights)).toBeUndefined();
      expect(check(-1, 1)).toBe('STAY_IN_PAST');
      expect(check(0, settings.maxStayNights + 1)).toBe('STAY_TOO_LONG');
      expect(check(settings.bookingHorizonDays, 1)).toBeUndefined();
      expect(check(settings.bookingHorizonDays + 1, 1)).toBe('STAY_TOO_FAR_AHEAD');
    }
  });
});
