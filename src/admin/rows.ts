import { isUuid } from '../search/views.ts';

/** Opaque page cursor: the last row's createdAt and id, base64url. */
export function encodeBookingCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}

export function decodeBookingCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [at, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(at ?? '');
  if (rest.length > 0 || !isUuid(id) || Number.isNaN(createdAt.getTime())) return null;
  if (createdAt.toISOString() !== at) return null;
  return { createdAt, id };
}

/**
 * The guest's name for staff: "Given Family" for a Latin-script name; otherwise the native name,
 * family first, with the Latin-script name after it. Null once the booking was anonymized.
 */
export function guestDisplayName(guest: {
  guestGivenName: string | null;
  guestFamilyName: string | null;
  guestGivenNameLatin: string | null;
  guestFamilyNameLatin: string | null;
}): string | null {
  const join = (...parts: Array<string | null>) =>
    parts.filter((part): part is string => !!part).join(' ');
  const latin = join(guest.guestGivenNameLatin, guest.guestFamilyNameLatin);
  const nativeIsLatin =
    guest.guestGivenName === guest.guestGivenNameLatin &&
    guest.guestFamilyName === guest.guestFamilyNameLatin;
  const native = nativeIsLatin ? latin : join(guest.guestFamilyName, guest.guestGivenName);
  if (!native) return latin || null;
  return nativeIsLatin || !latin ? native : `${native} (${latin})`;
}
