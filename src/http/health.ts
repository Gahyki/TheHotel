import type { HotelDeps } from '../core/deps.ts';
import { errorResponse, jsonResponse } from './respond.ts';

/** GET: proves the consumer reached the database through the library's contract. */
export function createHealthHandler(deps: Pick<HotelDeps, 'db' | 'clock'>) {
  return async (_request: Request): Promise<Response> => {
    try {
      const { properties } = await deps.db.orm.public.Property.aggregate((aggregate) => ({
        properties: aggregate.count(),
      }));
      return jsonResponse({ ok: true, properties, checkedAt: deps.clock.now().toISOString() });
    } catch (error) {
      return errorResponse(error);
    }
  };
}
