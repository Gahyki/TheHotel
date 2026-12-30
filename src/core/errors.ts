/**
 * Stable error codes. The consumer maps each to a translated message (see `@gahyki/thehotel/i18n`).
 * Codes marked reserved are never thrown (payment outcomes are PlaceBookingResult answers, and a
 * cancellation the states refuse is BOOKING_STATE_INVALID); they stay so consumers that map every
 * code keep compiling.
 */
export const ERROR_HTTP_STATUS = {
  VALIDATION_FAILED: 400,
  DATE_INVALID: 400,
  TIME_INVALID: 400,
  STAY_CHECKOUT_NOT_AFTER_CHECKIN: 400,
  STAY_IN_PAST: 400,
  STAY_TOO_LONG: 400,
  STAY_TOO_FAR_AHEAD: 400,
  OCCUPANCY_INVALID: 400,
  NAME_INVALID: 400,
  NAME_ROMANIZATION_REQUIRED: 400,
  EMAIL_INVALID: 400,
  PHONE_INVALID: 400,
  CANCELLATION_RULES_INVALID: 400,
  TIER_LADDER_INVALID: 400,
  PROPERTY_NOT_FOUND: 404,
  ROOM_TYPE_NOT_FOUND: 404,
  RATE_PLAN_NOT_FOUND: 404,
  HOLD_NOT_FOUND: 404,
  BOOKING_NOT_FOUND: 404,
  PROFILE_NOT_FOUND: 404,
  RATE_NOT_AVAILABLE: 409,
  INVENTORY_UNAVAILABLE: 409,
  INVENTORY_BELOW_ALLOCATED: 409,
  HOLD_EXPIRED: 409,
  HOLD_NOT_ACTIVE: 409,
  BOOKING_STATE_INVALID: 409,
  CANCELLATION_NOT_ALLOWED: 409, // reserved
  PAYMENT_IN_PROGRESS: 409,
  PAYMENT_ATTEMPTS_EXHAUSTED: 409, // reserved
  PRICE_CHANGED: 409,
  CONFLICT: 409,
  PAYMENT_DECLINED: 402, // reserved
  PAYMENT_TIMEOUT: 504, // reserved
  PAYMENT_ERROR: 502, // reserved
  HOLD_LIMIT_REACHED: 429,
  UNSUPPORTED_MEDIA_TYPE: 415,
  ADMIN_ACCESS_DENIED: 403,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;
export const ERROR_CODES = Object.keys(ERROR_HTTP_STATUS) as ErrorCode[];

/** One problem with one input field; `path` is dotted, e.g. `guest.phone`. */
export interface FieldIssue {
  path: string;
  code: ErrorCode;
}

export interface HotelErrorDetails {
  issues?: FieldIssue[];
  [key: string]: unknown;
}

export class HotelError extends Error {
  readonly code: ErrorCode;
  readonly details: HotelErrorDetails;

  constructor(
    code: ErrorCode,
    message: string = code,
    details: HotelErrorDetails = {},
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'HotelError';
    this.code = code;
    this.details = details;
  }

  get httpStatus(): number {
    return ERROR_HTTP_STATUS[this.code];
  }
}

export function isHotelError(value: unknown): value is HotelError {
  return value instanceof HotelError;
}

export function validationError(issues: FieldIssue[], message = 'Validation failed'): HotelError {
  return new HotelError('VALIDATION_FAILED', message, { issues });
}
