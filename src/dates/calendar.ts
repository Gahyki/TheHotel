import { type FieldIssue, HotelError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { IsoDate, LocalTime, Stay } from '../core/types.ts';

/** Every property is in Japan. Asia/Tokyo has no DST, but the code still asks the IANA zone. */
export const HOTEL_TIME_ZONE = 'Asia/Tokyo';

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** month is 1-12. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** True only for a real calendar date written `YYYY-MM-DD` (so 2027-02-29 is false, 2028-02-29 true). */
export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string') return false;
  const match = value.match(ISO_DATE);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return year >= 1000 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export function parseIsoDate(value: unknown, path = 'date'): IsoDate {
  if (!isIsoDate(value)) {
    throw new HotelError('DATE_INVALID', `Not a valid calendar date: ${String(value)}`, {
      issues: [{ path, code: 'DATE_INVALID' }],
    });
  }
  return value;
}

export function parseLocalTime(value: unknown, path = 'time'): LocalTime {
  if (typeof value !== 'string' || !LOCAL_TIME.test(value)) {
    throw new HotelError('TIME_INVALID', `Not a valid HH:MM time: ${String(value)}`, {
      issues: [{ path, code: 'TIME_INVALID' }],
    });
  }
  return value;
}

function toDayNumber(date: IsoDate): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function fromDayNumber(dayNumber: number): IsoDate {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10) as IsoDate;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  if (!Number.isInteger(days)) throw new RangeError('days must be an integer');
  return fromDayNumber(toDayNumber(date) + days);
}

/** The first 29 February on or after `from`, e.g. 2028-02-29 from 2026-12-29 and from 2028-02-29 itself. */
export function nextLeapDay(from: IsoDate): IsoDate {
  const year = Number(from.slice(0, 4));
  for (let candidate = from.slice(5) <= '02-29' ? year : year + 1; ; candidate++) {
    if (isLeapYear(candidate)) return `${candidate}-02-29` as IsoDate;
  }
}

export function compareIsoDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function nightsBetween(checkIn: IsoDate, checkOut: IsoDate): number {
  return toDayNumber(checkOut) - toDayNumber(checkIn);
}

/** The dates whose nights the stay occupies: checkIn up to, not including, checkOut. */
export function eachNight(stay: Stay): IsoDate[] {
  const nights = nightsBetween(stay.checkIn, stay.checkOut);
  return Array.from({ length: Math.max(0, nights) }, (_, index) => addDays(stay.checkIn, index));
}

/** Validates both dates and that check-out is strictly after check-in. */
export function parseStay(input: { checkIn: unknown; checkOut: unknown }): Stay {
  const issues: FieldIssue[] = [];
  if (!isIsoDate(input.checkIn)) issues.push({ path: 'checkIn', code: 'DATE_INVALID' });
  if (!isIsoDate(input.checkOut)) issues.push({ path: 'checkOut', code: 'DATE_INVALID' });
  if (issues.length > 0) throw new HotelError('DATE_INVALID', 'Invalid stay dates', { issues });
  const stay = { checkIn: input.checkIn as IsoDate, checkOut: input.checkOut as IsoDate };
  if (compareIsoDates(stay.checkOut, stay.checkIn) <= 0) {
    throw new HotelError('STAY_CHECKOUT_NOT_AFTER_CHECKIN', 'Check-out must be after check-in', {
      issues: [{ path: 'checkOut', code: 'STAY_CHECKOUT_NOT_AFTER_CHECKIN' }],
    });
  }
  return stay;
}

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: HOTEL_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

type ZonedParts = Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;

function zonedParts(instant: Date): ZonedParts {
  const parts = Object.fromEntries(
    partsFormatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function zoneOffsetMs(instant: Date): number {
  const p = zonedParts(instant);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The hotel-local date and time of an instant. */
export function instantToHotelLocal(instant: Date): { date: IsoDate; time: LocalTime } {
  const p = zonedParts(instant);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${p.year}-${pad(p.month)}-${pad(p.day)}` as IsoDate,
    time: `${pad(p.hour)}:${pad(p.minute)}`,
  };
}

export function todayInHotelZone(now: Date): IsoDate {
  return instantToHotelLocal(now).date;
}

/** The instant of a hotel-local wall time, e.g. check-in at 15:00 on a date. */
export function hotelLocalToInstant(date: IsoDate, time: LocalTime): Date {
  const [hour, minute] = parseLocalTime(time).split(':').map(Number) as [number, number];
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const first = wall - zoneOffsetMs(new Date(wall));
  return new Date(wall - zoneOffsetMs(new Date(first)));
}

/** Signed hours from `from` to `to` (negative when `to` is earlier). */
export function hoursBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 3_600_000;
}

/**
 * Same-day booking is allowed: check-in may be today in Asia/Tokyo, never earlier,
 * whatever the guest's own zone is.
 */
export function assertBookableStay(
  stay: Stay,
  context: { now: Date; settings: Pick<HotelSettings, 'maxStayNights' | 'bookingHorizonDays'> },
): void {
  const today = todayInHotelZone(context.now);
  if (compareIsoDates(stay.checkIn, today) < 0) {
    throw new HotelError('STAY_IN_PAST', 'Check-in is before today in Asia/Tokyo', {
      issues: [{ path: 'checkIn', code: 'STAY_IN_PAST' }],
      today,
    });
  }
  if (nightsBetween(stay.checkIn, stay.checkOut) > context.settings.maxStayNights) {
    throw new HotelError('STAY_TOO_LONG', 'Stay is longer than allowed', {
      issues: [{ path: 'checkOut', code: 'STAY_TOO_LONG' }],
      maxStayNights: context.settings.maxStayNights,
    });
  }
  if (compareIsoDates(stay.checkIn, addDays(today, context.settings.bookingHorizonDays)) > 0) {
    throw new HotelError('STAY_TOO_FAR_AHEAD', 'Check-in is beyond the booking horizon', {
      issues: [{ path: 'checkIn', code: 'STAY_TOO_FAR_AHEAD' }],
    });
  }
}
