import { describe, expect, it, vi } from 'vitest';
import { generateBookingReference, normalizeBookingReference } from './reference.ts';

describe('generateBookingReference', () => {
  it('is 10 Crockford base32 characters from the low five bits of each byte', () => {
    const bytes = Uint8Array.from([0, 1, 9, 10, 17, 18, 20, 31, 32, 255]);
    expect(generateBookingReference(() => bytes)).toBe('019AHJMZ0Z');
  });

  it('never uses I, L, O or U, and draws from crypto.getRandomValues by default', () => {
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const reference = generateBookingReference();
      expect(reference).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
      seen.add(reference);
    }
    expect(spy).toHaveBeenCalledTimes(200);
    expect(seen.size).toBe(200);
    spy.mockRestore();
  });

  it('refuses a source that gives too few bytes', () => {
    expect(() => generateBookingReference(() => new Uint8Array(9))).toThrow(RangeError);
  });
});

describe('normalizeBookingReference', () => {
  it('reads a reference as a guest may type it', () => {
    expect(normalizeBookingReference(' 019ah-jmz0z ')).toBe('019AHJMZ0Z');
    expect(normalizeBookingReference('O19AHJMZOZ')).toBe('019AHJMZ0Z');
    expect(normalizeBookingReference('i19AHJMZ0Z')).toBe('119AHJMZ0Z');
    expect(normalizeBookingReference('L19AHJMZ0Z')).toBe('119AHJMZ0Z');
    expect(normalizeBookingReference('０１９ＡＨ－ＪＭＺ０Ｚ')).toBe('019AHJMZ0Z');
  });

  it('refuses anything that cannot be a reference', () => {
    for (const input of ['', '019AHJMZ0', '019AHJMZ0ZZ', '019AHJMZ0U', '019AHJMZ0!']) {
      expect(normalizeBookingReference(input)).toBeNull();
    }
  });
});
