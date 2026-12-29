import { describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { denyAllAdmin, requireAdmin } from './guard.ts';
import type { AdminGuard } from './types.ts';

const allow: AdminGuard = () => ({ id: 'staff-1', displayName: 'Staff' });

async function codeOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return error instanceof HotelError ? error.code : 'not a HotelError';
  }
}

describe('requireAdmin', () => {
  it('denies without a guard and when the guard returns null', async () => {
    const context = { headers: new Headers() };
    expect(await codeOf(() => requireAdmin(undefined, context))).toBe('ADMIN_ACCESS_DENIED');
    expect(await codeOf(() => requireAdmin(denyAllAdmin, context))).toBe('ADMIN_ACCESS_DENIED');
  });

  it('refuses requests a browser marks as started by another site, before asking the guard', async () => {
    let asked = 0;
    const counting: AdminGuard = (context) => {
      asked += 1;
      return allow(context);
    };
    for (const site of ['cross-site', 'same-site', 'Cross-Site']) {
      const context = { headers: new Headers({ 'sec-fetch-site': site }) };
      expect(await codeOf(() => requireAdmin(counting, context))).toBe('ADMIN_ACCESS_DENIED');
    }
    expect(asked).toBe(0);
  });

  it('lets first-party requests and requests without the header reach the guard', async () => {
    for (const headers of [
      new Headers({ 'sec-fetch-site': 'same-origin' }),
      new Headers({ 'sec-fetch-site': 'none' }),
      new Headers(),
    ]) {
      const admin = await requireAdmin(allow, { headers });
      expect(admin.id).toBe('staff-1');
    }
  });

  it('accepts a standard Request as the context, so a guard can check Host', async () => {
    const hostGuard: AdminGuard = (context) =>
      context.headers.get('host') === '127.0.0.1:4601' ? allow(context) : null;
    const request = (host: string) =>
      new Request('http://127.0.0.1:4601/admin', {
        headers: { host, 'sec-fetch-site': 'same-origin' },
      });
    expect((await requireAdmin(hostGuard, request('127.0.0.1:4601'))).id).toBe('staff-1');
    expect(await codeOf(() => requireAdmin(hostGuard, request('rebound.example')))).toBe(
      'ADMIN_ACCESS_DENIED',
    );
  });
});
