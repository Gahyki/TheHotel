import { describe, expect, it } from 'vitest';
import type { AuthorizeRequest } from '../payments/port.ts';
import { createFakePaymentPort } from './payments.ts';

const request = (key: string): AuthorizeRequest => ({
  idempotencyKey: key,
  amountYen: 33_000,
  currency: 'JPY',
  method: 'alipay',
  paymentToken: null,
  bookingReference: 'TESTREF001',
  description: 'test',
  customer: { email: 'guest@example.com', name: 'Guest', phoneE164: null, ip: null },
  metadata: {},
});

describe('fake payment port', () => {
  it('returns the settled result again for the same key', async () => {
    const port = createFakePaymentPort();
    port.queue('authorize', 'declined');
    const first = await port.authorize(request('k1'));
    const again = await port.authorize(request('k1'));
    expect(first.outcome).toBe('declined');
    expect(again).toEqual(first);
    expect((await port.authorize(request('k2'))).outcome).toBe('success');
  });

  it('lets a timed-out request that went through be found and never applies it twice', async () => {
    const port = createFakePaymentPort({ timeoutsApplied: true });
    port.queue('authorize', 'timeout');
    expect((await port.authorize(request('k1'))).outcome).toBe('timeout');
    expect((await port.retrieve({ idempotencyKey: 'k1', operation: 'authorize' }))?.outcome).toBe(
      'success',
    );
    expect((await port.authorize(request('k1'))).outcome).toBe('success');
    expect(port.applied('authorize')).toEqual(['k1']);
  });
});
