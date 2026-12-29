export interface HotelSettings {
  /** How long a hold keeps rooms out of sale while the guest pays. */
  holdMinutes: number;
  /** Declined payment attempts allowed per booking before its hold is released. */
  maxPaymentDeclines: number;
  maxStayNights: number;
  /** How far ahead (in days from today, Asia/Tokyo) check-in may be. */
  bookingHorizonDays: number;
  /** Rooms left at or below which a room type may be labelled scarce. */
  scarcityThreshold: number;
  /** Request header carrying the client IP on the consumer's host, or null to never read one. */
  clientIpHeader: string | null;
}

export const DEFAULT_SETTINGS: HotelSettings = {
  holdMinutes: 15,
  maxPaymentDeclines: 3,
  maxStayNights: 30,
  bookingHorizonDays: 365,
  scarcityThreshold: 2,
  clientIpHeader: null,
};

export function resolveSettings(overrides: Partial<HotelSettings> = {}): HotelSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}
