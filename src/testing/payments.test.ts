import { describe, expect, it } from 'vitest';
import type { AuthorizeRequest, ProviderReturn, RetrieveRequest } from '../payments/port.ts';
import { createFakePaymentPort } from './payments.ts';

const request = (key: string): AuthorizeRequest => ({
  idempotencyKey: key,
  amount: 33_000,
  currency: 'USD',
  method: 'qr_wallet',
  paymentToken: null,
  bookingReference: 'TESTREF001',
  description: 'test',
  customer: { email: 'guest@example.com', name: 'Guest', phoneE164: null, ip: null },
  metadata: {},
});

const lookup = (key: string, providerReturn: ProviderReturn | null = null): RetrieveRequest => ({
  idempotencyKey: key,
  operation: 'authorize',
  providerReference: null,
  method: 'qr_wallet',
  amount: 33_000,
  currency: 'USD',
  providerReturn,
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
    expect((await port.retrieve(lookup('k1')))?.outcome).toBe('success');
    expect((await port.authorize(request('k1'))).outcome).toBe('success');
    expect(port.applied('authorize')).toEqual(['k1']);
  });
});

describe('fake payment port: wallets and requests in flight', () => {
  it('can charge on authorize like a wallet that cannot reserve', async () => {
    const port = createFakePaymentPort({ authorizeCaptures: true });
    const result = await port.authorize(request('k1'));
    expect(result.outcome === 'success' && result.status).toBe('captured');
  });

  it('answers action_required until the guest finishes, then retrieve reports the outcome', async () => {
    const port = createFakePaymentPort();
    port.queue('authorize', 'action_required', 'action_required');
    const first = await port.authorize(request('k1'));
    expect(first.outcome).toBe('action_required');
    expect((await port.authorize(request('k1'))).outcome).toBe('action_required');
    port.completeAction('k1', 'success');
    const settled = await port.retrieve(lookup('k1'));
    expect(settled?.outcome).toBe('success');
    if (first.outcome === 'action_required' && settled?.outcome === 'success') {
      expect(settled.providerReference).toBe(first.providerReference);
    }
    await port.authorize(request('k2'));
    port.completeAction('k2', 'declined');
    expect((await port.retrieve(lookup('k2')))?.outcome).toBe('declined');
    expect(port.applied('authorize')).toEqual(['k1']);
  });

  it('records what each retrieve was given, including the provider return', async () => {
    const port = createFakePaymentPort();
    await port.retrieve(lookup('k1', { return_token: 'token-1' }));
    expect(port.calls).toEqual([
      {
        operation: 'retrieve',
        idempotencyKey: 'k1',
        request: lookup('k1', { return_token: 'token-1' }),
      },
    ]);
  });

  it('refuses a second request with a key that is still in flight', async () => {
    const port = createFakePaymentPort();
    const release = port.pause('authorize');
    const first = port.authorize(request('k1'));
    const second = await port.authorize(request('k1'));
    expect(second.outcome === 'error' && second.errorCode).toBe('idempotency_key_in_use');
    expect(second.outcome === 'error' && second.retryable).toBe(true);
    release();
    expect((await first).outcome).toBe('success');
    expect(port.applied('authorize')).toEqual(['k1']);
  });
});
