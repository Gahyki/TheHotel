import { requireAdmin } from '../admin/guard.ts';
import { HotelError, isHotelError } from '../core/errors.ts';
import type { Locale } from '../core/types.ts';
import { type I18n, i18nFor } from '../i18n/i18n.ts';
import { isJsonRequest, readJsonObject } from './parse.ts';
import { errorResponse, jsonResponse, reportError } from './respond.ts';
import { createRoutes, isAdminRoute, type Method, matchRoute } from './routes.ts';
import type { BookingApi, BookingApiOptions } from './types.ts';

const WITH_BODY = new Set(['POST', 'PUT']);

/** Routes and request rules are listed on BookingApi. Unknown paths: 404 JSON; wrong method: 405. */
export function createBookingApi(options: BookingApiOptions): BookingApi {
  const { deps } = options;
  const basePath = options.basePath.split('/').filter(Boolean).join('/');
  const prefix = basePath === '' ? '' : `/${basePath}`;
  const routes = createRoutes(deps, options.onError);
  const i18n = i18nFor(deps.settings);

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const locale = requestLocale(i18n, url, request);
    try {
      const path = relativePath(url.pathname, prefix);
      const match = path === null ? null : matchRoute(routes, path);
      if (!match) return routeError(404, 'NOT_FOUND', 'Not found');
      const method = request.method.toUpperCase();
      const handler = match.route.methods[method as Method];
      if (!handler) {
        return routeError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed', {
          allow: Object.keys(match.route.methods).join(', '),
        });
      }
      if (WITH_BODY.has(method) && !isJsonRequest(request)) {
        throw new HotelError('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
      }
      const admin = isAdminRoute(match.route)
        ? await requireAdmin(options.adminGuard, request)
        : null;
      const body = WITH_BODY.has(method) ? await readJsonObject(request) : {};
      const outcome = await handler({
        request,
        query: url.searchParams,
        params: match.params,
        locale,
        body,
        paymentDeps: () => ({ ...deps, payments: options.payments(request) }),
        admin,
        owned: async (asked) => {
          const access = { ...asked, id: asked.id.toLowerCase() };
          if (await options.guestAccess(access, request)) return access.id;
          const code = access.kind === 'hold' ? 'HOLD_NOT_FOUND' : 'BOOKING_NOT_FOUND';
          throw new HotelError(code, 'Not found');
        },
      });
      if (outcome instanceof Response) return outcome;
      if (outcome.event && options.onChange) {
        try {
          await options.onChange(outcome.event, request);
        } catch {
          // The write has committed; the hook handles its own errors.
        }
      }
      return jsonResponse(outcome.data, { status: outcome.status ?? 200 });
    } catch (error) {
      if (!isHotelError(error) || error.code === 'INTERNAL') {
        await reportError(options.onError, error, request);
      }
      return errorResponse(localized(i18n, error, locale), locale, i18n);
    }
  };

  return { handle };
}

/** ?locale= when it means one of the site's locales (i18n.match), else Accept-Language. */
function requestLocale(i18n: I18n, url: URL, request: Request): Locale {
  return (
    i18n.match(url.searchParams.get('locale')) ??
    i18n.negotiate(request.headers.get('accept-language'))
  );
}

/** The path below the prefix, or null outside it. */
function relativePath(pathname: string, prefix: string): string | null {
  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : null;
}

function localized(i18n: I18n, error: unknown, locale: Locale): unknown {
  if (!isHotelError(error) || error.code === 'INTERNAL') return error;
  return new HotelError(error.code, i18n.errorMessage(error.code, locale), error.details, {
    cause: error,
  });
}

/** 404 and 405 concern the route, not the domain, so they have no ErrorCode. */
function routeError(
  status: 404 | 405,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error: { code, message, details: {} } },
    { status, headers: { 'cache-control': 'no-store', ...headers } },
  );
}
