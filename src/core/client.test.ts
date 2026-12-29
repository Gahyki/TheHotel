import { describe, expect, it } from 'vitest';
import { clientKeyFor, readClientIp } from './client.ts';

const settings = { clientIpHeader: 'x-real-ip' };

describe('client key', () => {
  it('is off without a configured header', () => {
    const headers = new Headers({ 'x-real-ip': '203.0.113.7' });
    expect(clientKeyFor(headers, { clientIpHeader: null })).toBeNull();
    expect(readClientIp(headers, { clientIpHeader: null })).toBeNull();
  });

  it('hashes the IP and never returns it', () => {
    const key = clientKeyFor(new Headers({ 'x-real-ip': ' 203.0.113.7 ' }), settings);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('203.0.113.7');
    expect(clientKeyFor(new Headers({ 'x-real-ip': '203.0.113.7' }), settings)).toBe(key);
    expect(clientKeyFor(new Headers({ 'x-real-ip': '203.0.113.8' }), settings)).not.toBe(key);
  });

  it('puts every request without the header in one shared bucket', () => {
    const a = clientKeyFor(new Headers(), settings);
    const b = clientKeyFor(new Headers({ 'x-real-ip': '' }), settings);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toBe(a);
  });
});
