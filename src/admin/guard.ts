import { HotelError } from '../core/errors.ts';
import type { AdminGuard, AdminRequestContext, VerifiedAdmin } from './types.ts';

export const denyAllAdmin: AdminGuard = () => null;

/** Browsers send these for requests started by the admin's own pages or typed in the address bar. */
const FIRST_PARTY_FETCH_SITES = new Set(['same-origin', 'none']);

/**
 * Throws ADMIN_ACCESS_DENIED unless the guard returns a principal. A missing guard denies, and so
 * does a request a browser marks as started by another site (Sec-Fetch-Site), before the guard runs.
 */
export async function requireAdmin(
  guard: AdminGuard | undefined,
  context: AdminRequestContext,
): Promise<VerifiedAdmin> {
  const fetchSite = context.headers.get('sec-fetch-site');
  if (fetchSite !== null && !FIRST_PARTY_FETCH_SITES.has(fetchSite.toLowerCase())) {
    throw new HotelError('ADMIN_ACCESS_DENIED', 'Admin access denied');
  }
  const principal = guard ? await guard(context) : null;
  if (!principal) throw new HotelError('ADMIN_ACCESS_DENIED', 'Admin access denied');
  return principal as VerifiedAdmin;
}
