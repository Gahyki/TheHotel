import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { DEFAULT_SETTINGS } from '../core/settings.ts';
import type { IsoDate } from '../core/types.ts';
import {
  addDays,
  assertBookableStay,
  eachNight,
  hotelLocalToInstant,
  instantToHotelLocal,
  isIsoDate,
  nextLeapDay,
  nightsBetween,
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
});
