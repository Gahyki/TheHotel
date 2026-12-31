import { type FieldIssue, HotelError } from '../core/errors.ts';
import type { HotelSettings } from '../core/settings.ts';
import type { IsoDate, LocalTime, Stay, TimeZone } from '../core/types.ts';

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

const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The zone's parts formatter, or a RangeError for a name Intl does not know. */
function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * An IANA time zone name Intl knows ("Europe/London", "UTC"); an offset such as "+05:30" is not
 * one.
 */
export function isTimeZone(value: unknown): value is TimeZone {
  if (typeof value !== 'string' || !ZONE_NAME.test(value)) return false;
  try {
    partsFormatter(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone as Intl spells it ("asia/tokyo" becomes "Asia/Tokyo"). Throws VALIDATION_FAILED at
 * `path`.
 */
export function parseTimeZone(value: unknown, path = 'timezone'): TimeZone {
  if (!isTimeZone(value)) {
    throw new HotelError('VALIDATION_FAILED', `Not an IANA time zone: ${String(value)}`, {
      issues: [{ path, code: 'VALIDATION_FAILED' }],
    });
  }
  return partsFormatter(value).resolvedOptions().timeZone;
}

type ZonedParts = Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;

function zonedParts(instant: Date | number, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    partsFormatter(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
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

/** The zone's offset from UTC at an instant, in milliseconds (whole seconds). */
function zoneOffsetMs(instantMs: number, timeZone: string): number {
  const p = zonedParts(instantMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** The local date and time of an instant in a zone. */
export function instantToLocal(
  instant: Date,
  timeZone: TimeZone,
): { date: IsoDate; time: LocalTime } {
  const p = zonedParts(instant, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${p.year}-${pad(p.month)}-${pad(p.day)}` as IsoDate,
    time: `${pad(p.hour)}:${pad(p.minute)}`,
  };
}

/** Today's date in the zone at `now`: what same-day booking, the horizon and no-shows go by. */
export function todayInZone(now: Date, timeZone: TimeZone): IsoDate {
  return instantToLocal(now, timeZone).date;
}

/**
 * The instant of a local wall time in a zone, e.g. check-in at 15:00 on a date. On a day the
 * clocks change it follows Temporal's "compatible" rule: a time that does not exist (in the gap
 * when clocks go forward) moves forward by the gap, so 02:30 becomes 03:30; a time that occurs
 * twice (when clocks go back) is its first occurrence, before the change.
 */
export function localToInstant(date: IsoDate, time: LocalTime, timeZone: TimeZone): Date {
  const [hour, minute] = parseLocalTime(time).split(':').map(Number) as [number, number];
  const [year, month, day] = parseIsoDate(date).split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const before = zoneOffsetMs(wall - DAY_MS, timeZone);
  const offsets = new Set([
    before,
    zoneOffsetMs(wall, timeZone),
    zoneOffsetMs(wall + DAY_MS, timeZone),
  ]);
  const matches = [...offsets]
    .map((offset) => wall - offset)
    .filter((instant) => zoneOffsetMs(instant, timeZone) === wall - instant)
    .sort((a, b) => a - b);
  return new Date(matches[0] ?? wall - before);
}

/** Signed hours from `from` to `to` (negative when `to` is earlier). */
export function hoursBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 3_600_000;
}

/**
 * Same-day booking is allowed: check-in may be today in the property's zone, never earlier,
 * whatever the guest's own zone is. The horizon counts from that day too.
 */
export function assertBookableStay(
  stay: Stay,
  context: {
    now: Date;
    timeZone: TimeZone;
    settings: Pick<HotelSettings, 'maxStayNights' | 'bookingHorizonDays'>;
  },
): void {
  const today = todayInZone(context.now, context.timeZone);
  if (compareIsoDates(stay.checkIn, today) < 0) {
    throw new HotelError('STAY_IN_PAST', "Check-in is before today in the property's time zone", {
      issues: [{ path: 'checkIn', code: 'STAY_IN_PAST' }],
      today,
      timezone: context.timeZone,
    });
  }
  assertStayLength(stay, context.settings);
  if (compareIsoDates(stay.checkIn, addDays(today, context.settings.bookingHorizonDays)) > 0) {
    throw new HotelError('STAY_TOO_FAR_AHEAD', 'Check-in is beyond the booking horizon', {
      issues: [{ path: 'checkIn', code: 'STAY_TOO_FAR_AHEAD' }],
    });
  }
}

/** STAY_TOO_LONG past maxStayNights: the part of assertBookableStay no zone decides. */
export function assertStayLength(stay: Stay, settings: Pick<HotelSettings, 'maxStayNights'>): void {
  if (nightsBetween(stay.checkIn, stay.checkOut) > settings.maxStayNights) {
    throw new HotelError('STAY_TOO_LONG', 'Stay is longer than allowed', {
      issues: [{ path: 'checkOut', code: 'STAY_TOO_LONG' }],
      maxStayNights: settings.maxStayNights,
    });
  }
}
