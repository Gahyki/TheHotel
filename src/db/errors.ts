/** Postgres SQLSTATE of a driver error (Prisma 8 SqlQueryError.sqlState), or null. */
export function sqlStateOf(error: unknown): string | null {
  const state = (error as { sqlState?: unknown } | null)?.sqlState;
  return typeof state === 'string' ? state : null;
}

/**
 * True when the error is a violation of the named check or unique constraint. Prisma 8 adds a hash
 * suffix to constraint names (e.g. `inventory_day_no_oversell_bd8310e8`).
 */
export function violatesConstraint(error: unknown, name: string): boolean {
  const constraint = (error as { constraint?: unknown } | null)?.constraint;
  if (typeof constraint !== 'string') return false;
  return constraint === name || new RegExp(`^${name}_[0-9a-f]{8}$`).test(constraint);
}

export const DEADLOCK_DETECTED = '40P01';
export const UNIQUE_VIOLATION = '23505';
export const CHECK_VIOLATION = '23514';
