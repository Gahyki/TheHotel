/** Crockford base32: no I, L, O or U, so a reference read aloud or retyped stays unambiguous. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 10;

function cryptoBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/**
 * Short, unambiguous confirmation code for guests and email: 10 chars of Crockford base32 (50 bits).
 * The default source is crypto.getRandomValues; tests pass their own. placeBooking draws a new code
 * when the insert hits the unique reference.
 */
export function generateBookingReference(
  randomBytes: (length: number) => Uint8Array = cryptoBytes,
): string {
  const bytes = randomBytes(LENGTH);
  if (bytes.length < LENGTH) throw new RangeError(`need ${LENGTH} random bytes`);
  // 256 is a multiple of 32, so the low five bits of each byte are uniform.
  return Array.from(bytes.subarray(0, LENGTH), (byte) => ALPHABET[byte & 31]).join('');
}

/**
 * A reference as a guest may type it: full-width forms folded (NFKC), case, spaces and hyphens
 * ignored, O read as 0, I and L as 1.
 */
export function normalizeBookingReference(input: string): string | null {
  const value = input
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{10}$/.test(value) ? value : null;
}
