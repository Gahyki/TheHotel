export interface HotelSettings {
  /** How long a hold keeps rooms out of sale while the guest pays. */
  holdMinutes: number;
  /** Rooms one hold may take. */
  maxRoomsPerHold: number;
  /** Active, unexpired holds one client (see clientIpHeader) may have at once; HOLD_LIMIT_REACHED beyond. */
  maxActiveHoldsPerClient: number;
  /** Declined payment attempts allowed per booking before its hold is released. */
  maxPaymentDeclines: number;
  /**
   * Each authorize call keeps the hold's rooms until at least now + this, so a payment in flight
   * never loses its rooms to expiry. Keep it at or above paymentAttemptStaleSeconds.
   */
  paymentGraceSeconds: number;
  /**
   * A pending attempt younger than this is still in flight: retries get PAYMENT_IN_PROGRESS and the
   * resolver leaves it alone. Must exceed the payment adapters' own request timeout.
   */
  paymentAttemptStaleSeconds: number;
  maxStayNights: number;
  /** How far ahead (in days from today, Asia/Tokyo) check-in may be. */
  bookingHorizonDays: number;
  /** Rooms left at or below which a room type may be labelled scarce. */
  scarcityThreshold: number;
  /**
   * Request header that holds exactly the client IP, set by the consumer's host and not forgeable by
   * the client. Null turns the per-client hold cap off (development only).
   */
  clientIpHeader: string | null;
}

export const DEFAULT_SETTINGS: HotelSettings = {
  holdMinutes: 15,
  maxRoomsPerHold: 4,
  maxActiveHoldsPerClient: 3,
  maxPaymentDeclines: 3,
  paymentGraceSeconds: 300,
  paymentAttemptStaleSeconds: 120,
  maxStayNights: 30,
  // About 18 months, so stays across 29 February 2028 are bookable from late 2026.
  bookingHorizonDays: 540,
  scarcityThreshold: 2,
  clientIpHeader: null,
};

export function resolveSettings(overrides: Partial<HotelSettings> = {}): HotelSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}
