import { HotelError, isHotelError } from '../core/errors.ts';
import type { Locale } from '../core/types.ts';
import { createI18n, type I18n } from '../i18n/i18n.ts';

const BASE = createI18n({ locales: ['en'], defaultLocale: 'en' });

/** Success envelope: `{ "data": ... }`. Dates serialize as ISO 8601 strings. */
export function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(
    { data },
    { ...init, headers: { 'cache-control': 'no-store', ...init.headers } },
  );
}

/**
 * Error envelope: `{ "error": { "code", "message", "details" } }`. The consumer translates `code`
 * (I18n.errorMessage). Unknown errors become INTERNAL, whose message is always
 * i18n.errorMessage('INTERNAL', locale) and whose details are empty, so nothing of the cause shows.
 */
export function errorResponse(error: unknown, locale: Locale = 'en', i18n: I18n = BASE): Response {
  const hotelError = isHotelError(error)
    ? error
    : new HotelError('INTERNAL', 'Internal error', {}, { cause: error });
  const internal = hotelError.code === 'INTERNAL';
  return Response.json(
    {
      error: {
        code: hotelError.code,
        message: internal ? i18n.errorMessage('INTERNAL', locale) : hotelError.message,
        details: internal ? {} : hotelError.details,
      },
    },
    { status: hotelError.httpStatus, headers: { 'cache-control': 'no-store' } },
  );
}

/** Tells the site's onError about an error answered as INTERNAL; a failing hook is ignored. */
export async function reportError(
  onError: ((error: unknown, request: Request) => void | Promise<void>) | undefined,
  error: unknown,
  request: Request,
): Promise<void> {
  try {
    await onError?.(error, request);
  } catch {
    // The response goes out either way; the hook handles its own errors.
  }
}
