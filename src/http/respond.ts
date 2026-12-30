import { HotelError, isHotelError } from '../core/errors.ts';
import type { Locale } from '../core/types.ts';
import { errorMessage } from '../i18n/messages.ts';

/** Success envelope: `{ "data": ... }`. Dates serialize as ISO 8601 strings. */
export function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(
    { data },
    { ...init, headers: { 'cache-control': 'no-store', ...init.headers } },
  );
}

/**
 * Error envelope: `{ "error": { "code", "message", "details" } }`. The consumer translates `code`
 * (see errorMessage in the i18n entry). Unknown errors become INTERNAL, whose message is always
 * errorMessage('INTERNAL', locale) and whose details are empty, so nothing of the cause shows.
 */
export function errorResponse(error: unknown, locale: Locale = 'en'): Response {
  const hotelError = isHotelError(error)
    ? error
    : new HotelError('INTERNAL', 'Internal error', {}, { cause: error });
  const internal = hotelError.code === 'INTERNAL';
  return Response.json(
    {
      error: {
        code: hotelError.code,
        message: internal ? errorMessage('INTERNAL', locale) : hotelError.message,
        details: internal ? {} : hotelError.details,
      },
    },
    { status: hotelError.httpStatus, headers: { 'cache-control': 'no-store' } },
  );
}
