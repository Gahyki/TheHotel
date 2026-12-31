import type { HotelDeps } from '../core/deps.ts';
import { errorResponse, jsonResponse, reportError } from './respond.ts';

/**
 * GET: proves the consumer reached the database through the library's contract. A failure answers
 * 500 INTERNAL and is told to options.onError with the request.
 */
export function createHealthHandler(
  deps: Pick<HotelDeps, 'db' | 'clock'>,
  options: { onError?: (error: unknown, request: Request) => void | Promise<void> } = {},
) {
  return async (request: Request): Promise<Response> => {
    try {
      const { properties } = await deps.db.orm.public.Property.aggregate((aggregate) => ({
        properties: aggregate.count(),
      }));
      return jsonResponse({ ok: true, properties, checkedAt: deps.clock.now().toISOString() });
    } catch (error) {
      await reportError(options.onError, error, request);
      return errorResponse(error);
    }
  };
}
