import { HotelError, isHotelError } from '../core/errors.ts';

/** Success envelope: `{ "data": ... }`. Dates serialize as ISO 8601 strings. */
export function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(
    { data },
    { ...init, headers: { 'cache-control': 'no-store', ...init.headers } },
  );
}

/**
 * Error envelope: `{ "error": { "code", "message", "details" } }`. The consumer translates `code`
 * (see errorMessage in the i18n entry). Unknown errors become INTERNAL without their message.
 */
export function errorResponse(error: unknown): Response {
  const hotelError = isHotelError(error)
    ? error
    : new HotelError('INTERNAL', 'Internal error', {}, { cause: error });
  return Response.json(
    {
      error: {
        code: hotelError.code,
        message: hotelError.code === 'INTERNAL' ? 'Internal error' : hotelError.message,
        details: hotelError.code === 'INTERNAL' ? {} : hotelError.details,
      },
    },
    { status: hotelError.httpStatus, headers: { 'cache-control': 'no-store' } },
  );
}
