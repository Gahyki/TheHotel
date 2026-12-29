import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { clientKeyFor, readClientIp } from './client.ts';
import { resolveSettings } from './settings.ts';

const secret = 'test-client-key-secret-0123456789abcdef';
const settings = { clientIpHeader: 'x-real-ip', clientKeySecret: secret };

describe('client key', () => {
  it('is off without a configured header', () => {
    const headers = new Headers({ 'x-real-ip': '203.0.113.7' });
    const off = { clientIpHeader: null, clientKeySecret: null };
    expect(clientKeyFor(headers, off)).toBeNull();
    expect(readClientIp(headers, off)).toBeNull();
  });

  it('is a keyed hash of the IP that a plain hash of the IP does not match', () => {
    const key = clientKeyFor(new Headers({ 'x-real-ip': ' 203.0.113.7 ' }), settings);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('203.0.113.7');
    for (const input of ['203.0.113.7', 'thehotel-client:203.0.113.7']) {
      expect(key).not.toBe(createHash('sha256').update(input).digest('hex'));
    }
    expect(clientKeyFor(new Headers({ 'x-real-ip': '203.0.113.7' }), settings)).toBe(key);
    expect(clientKeyFor(new Headers({ 'x-real-ip': '203.0.113.8' }), settings)).not.toBe(key);
    const otherSecret = { ...settings, clientKeySecret: `${secret}-rotated` };
    expect(clientKeyFor(new Headers({ 'x-real-ip': '203.0.113.7' }), otherSecret)).not.toBe(key);
  });

  it('puts every request without the header in one shared bucket', () => {
    const a = clientKeyFor(new Headers(), settings);
    const b = clientKeyFor(new Headers({ 'x-real-ip': '' }), settings);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toBe(a);
  });

  it('refuses a header without a long enough secret', () => {
    const headers = new Headers({ 'x-real-ip': '203.0.113.7' });
    for (const clientKeySecret of [null, '', 'short']) {
      expect(() => clientKeyFor(headers, { clientIpHeader: 'x-real-ip', clientKeySecret })).toThrow(
        /clientKeySecret/,
      );
      expect(() => resolveSettings({ clientIpHeader: 'x-real-ip', clientKeySecret })).toThrow(
        /clientKeySecret/,
      );
    }
    expect(resolveSettings(settings).clientKeySecret).toBe(secret);
    expect(resolveSettings().clientIpHeader).toBeNull();
  });
});
