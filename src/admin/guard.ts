import { HotelError } from '../core/errors.ts';
import type { AdminGuard, AdminPrincipal } from './types.ts';

export const denyAllAdmin: AdminGuard = () => null;

/** Throws ADMIN_ACCESS_DENIED unless the guard returns a principal. A missing guard denies. */
export async function requireAdmin(
  guard: AdminGuard | undefined,
  request: Request,
): Promise<AdminPrincipal> {
  const principal = guard ? await guard(request) : null;
  if (!principal) throw new HotelError('ADMIN_ACCESS_DENIED', 'Admin access denied');
  return principal;
}
