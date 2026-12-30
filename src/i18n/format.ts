import {
  DEFAULT_LOCALE,
  type IsoDate,
  type Locale,
  type LocalTime,
  type TierKind,
  type Yen,
} from '../core/types.ts';
import { instantToHotelLocal, parseIsoDate, parseLocalTime } from '../dates/calendar.ts';

// Browser-safe (exported by /client): no database code, no node: modules, here or in helpers.
// Written by hand rather than with Intl, so server and browser render the same characters.

const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

interface DateCopy {
  weekdays: readonly string[];
  date(year: number, month: number, day: number, weekday: string): string;
  /** Between the date and the time. */
  separator: string;
  yen(digits: string): string;
}

const COPY: Record<Locale, DateCopy> = {
  en: {
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    date: (y, m, d, w) => `${w}, ${MONTHS_EN[m - 1]} ${d}, ${y}`,
    separator: ', ',
    yen: (digits) => `¥${digits}`,
  },
  ja: {
    weekdays: ['日', '月', '火', '水', '木', '金', '土'],
    date: (y, m, d, w) => `${y}年${m}月${d}日(${w})`,
    separator: ' ',
    yen: (digits) => `${digits}円`,
  },
  'zh-CN': {
    weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    date: (y, m, d, w) => `${y}年${m}月${d}日（${w}）`,
    separator: '',
    yen: (digits) => `${digits}日元`,
  },
  'zh-TW': {
    weekdays: ['週日', '週一', '週二', '週三', '週四', '週五', '週六'],
    date: (y, m, d, w) => `${y}年${m}月${d}日（${w}）`,
    separator: '',
    yen: (digits) => `${digits}日圓`,
  },
  ko: {
    weekdays: ['일', '월', '화', '수', '목', '금', '토'],
    date: (y, m, d, w) => `${y}년 ${m}월 ${d}일 (${w})`,
    separator: ' ',
    yen: (digits) => `${digits}엔`,
  },
};

const TIER_LABELS: Record<TierKind, Record<Locale, string>> = {
  double_king: {
    en: 'Double King',
    ja: 'ダブルキング',
    'zh-CN': '双特大床房',
    'zh-TW': '雙特大床房',
    ko: '더블 킹',
  },
  suite: { en: 'Suite', ja: 'スイート', 'zh-CN': '套房', 'zh-TW': '套房', ko: '스위트' },
  deluxe: { en: 'Deluxe', ja: 'デラックス', 'zh-CN': '豪华房', 'zh-TW': '豪華房', ko: '디럭스' },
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

function copyFor(locale: Locale): DateCopy {
  return Object.hasOwn(COPY, locale) ? COPY[locale] : COPY[DEFAULT_LOCALE];
}

/**
 * Tax-inclusive integer yen as shown to guests, always naming the yen: "¥12,345" (en), "12,345円"
 * (ja), "12,345日元" (zh-CN), "12,345日圓" (zh-TW), "12,345엔" (ko). No other currency, no decimals.
 */
export function formatYen(amountYen: Yen, locale: Locale): string {
  if (!Number.isSafeInteger(amountYen)) throw new RangeError(`not integer yen: ${amountYen}`);
  const digits = String(Math.abs(amountYen)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${amountYen < 0 ? '-' : ''}${copyFor(locale).yen(digits)}`;
}

/** A hotel-local date, e.g. "2028年2月29日(火)" in ja, "Tue, Feb 29, 2028" in en. Throws DATE_INVALID. */
export function formatHotelDate(date: IsoDate, locale: Locale): string {
  const valid = parseIsoDate(date);
  const [year, month, day] = valid.split('-').map(Number) as [number, number, number];
  const copy = copyFor(locale);
  const weekday = copy.weekdays[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? '';
  return copy.date(year, month, day, weekday);
}

/** An instant shown in Asia/Tokyo with a JST marker, e.g. "Tue, Feb 29, 2028, 15:00 JST". */
export function formatHotelDateTime(instant: Date, locale: Locale): string {
  if (Number.isNaN(instant.getTime())) throw new RangeError('not a valid instant');
  const { date, time } = instantToHotelLocal(instant);
  return `${formatHotelDate(date, locale)}${copyFor(locale).separator}${formatHotelTime(time, locale)}`;
}

/** "15:00 JST" in every locale (24-hour, as Japanese hotels state times). Throws TIME_INVALID. */
export function formatHotelTime(time: LocalTime, _locale: Locale): string {
  return `${parseLocalTime(time)} JST`;
}

/**
 * The fixed label of a tier class (all five kinds); "Double King" for the top tier. Kinds are a
 * closed database enum with no honest fallback label, so, unlike a locale, an unknown kind throws
 * RangeError.
 */
export function tierKindLabel(kind: TierKind, locale: Locale): string {
  if (!Object.hasOwn(TIER_LABELS, kind)) throw new RangeError(`unknown tier kind: ${kind}`);
  const labels = TIER_LABELS[kind];
  return Object.hasOwn(labels, locale) ? labels[locale] : labels[DEFAULT_LOCALE];
}
