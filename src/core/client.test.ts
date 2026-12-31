import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { clientKeyFor, clientNetwork, readClientIp } from './client.ts';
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

  it('keys an IPv6 client by its /64 and an IPv4-mapped one by its IPv4 address', () => {
    const keyOf = (ip: string) => clientKeyFor(new Headers({ 'x-real-ip': ip }), settings);
    expect(keyOf('2001:db8:1:2::1')).toBe(keyOf('2001:DB8:1:2:ffff:ffff:ffff:ffff'));
    expect(keyOf('2001:db8:1:2::1')).not.toBe(keyOf('2001:db8:1:3::1'));
    expect(keyOf('::ffff:203.0.113.7')).toBe(keyOf('203.0.113.7'));
    expect(keyOf('::ffff:cb00:7107')).toBe(keyOf('203.0.113.7'));
    expect(keyOf('::ffff:203.0.113.8')).not.toBe(keyOf('203.0.113.7'));
    expect(clientNetwork('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(clientNetwork('fe80::1:2:3:4%eth0')).toBe('fe80:0:0:0::/64');
    expect(clientNetwork('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
    expect(clientNetwork('::1')).toBe('0:0:0:0::/64');
    expect(clientNetwork('203.0.113.7')).toBe('203.0.113.7');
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
      expect(() =>
        resolveSettings({ paymentMethods: ['card'], clientIpHeader: 'x-real-ip', clientKeySecret }),
      ).toThrow(/clientKeySecret/);
    }
    expect(resolveSettings({ ...settings, paymentMethods: ['card'] }).clientKeySecret).toBe(secret);
    expect(resolveSettings({ paymentMethods: ['card'] }).clientIpHeader).toBeNull();
  });
});
