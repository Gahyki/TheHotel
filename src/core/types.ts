export const LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW', 'ko'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/** Text stored in every supported language. Keys are identifier-safe forms of the locales. */
export interface LocalizedText {
  en: string;
  ja: string;
  zhCN: string;
  zhTW: string;
  ko: string;
}

/** A calendar date in the hotel's zone (Asia/Tokyo), `YYYY-MM-DD`. Build one with `parseIsoDate`. */
export type IsoDate = string & { readonly __isoDate: true };

/** A wall-clock time in the hotel's zone, `HH:MM` (24-hour). */
export type LocalTime = string;

/** Integer Japanese yen. Never fractional, never another currency. */
export type Yen = number;

export type Currency = 'JPY';

export interface Stay {
  checkIn: IsoDate;
  /** Strictly after checkIn. */
  checkOut: IsoDate;
}

export interface Occupancy {
  adults: number;
  children: number;
  rooms: number;
}

/** Cross-property tier classes, best first. Double King is always a property's top tier. */
export const TIER_KINDS = ['double_king', 'suite', 'deluxe', 'superior', 'standard'] as const;
export type TierKind = (typeof TIER_KINDS)[number];

export const BOOKING_STATUSES = [
  'pending',
  'confirmed',
  'cancelled',
  'no_show',
  'checked_in',
  'checked_out',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export type HoldStatus = 'active' | 'converted' | 'released';
export type HoldReleaseReason = 'expired' | 'payment_failed' | 'guest_abandoned' | 'admin';
export type CancellationActor = 'guest' | 'admin' | 'system';
export type FeeKind = 'per_stay' | 'per_night' | 'per_guest_night';
export type NameScript = 'latin' | 'han' | 'kana' | 'hangul' | 'mixed' | 'other';

/** One window of a cancellation policy: cancelling at least `hoursBeforeCheckIn` before check-in costs `chargeBasisPoints` (1/100 of a percent) of the total. */
export interface CancellationRule {
  hoursBeforeCheckIn: number;
  chargeBasisPoints: number;
}

/**
 * The structured policy stored on a booking at the moment it was made. Rules are ordered by
 * hoursBeforeCheckIn, largest first, and the charge never falls as check-in gets closer.
 */
export interface PolicySnapshot {
  version: 1;
  refundable: boolean;
  policyCode: string | null;
  /** Ordered by hoursBeforeCheckIn, largest first. Empty for non-refundable rates. */
  rules: CancellationRule[];
  timezone: 'Asia/Tokyo';
  checkIn: IsoDate;
  checkInTime: LocalTime;
  /** ISO 8601 instant of check-in (checkIn at checkInTime, Asia/Tokyo). */
  checkInAt: string;
}

export interface Page<T> {
  items: T[];
  /** Opaque cursor for the next page, or null at the end. */
  nextCursor: string | null;
}
