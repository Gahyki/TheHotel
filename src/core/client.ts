import { createHmac } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { type HotelSettings, MIN_CLIENT_KEY_SECRET_LENGTH } from './settings.ts';

export interface HeaderSource {
  get(name: string): string | null;
}

/** The client IP from settings.clientIpHeader, or null when the setting is off or the header is empty. */
export function readClientIp(
  headers: HeaderSource,
  settings: Pick<HotelSettings, 'clientIpHeader'>,
): string | null {
  if (!settings.clientIpHeader) return null;
  const value = headers.get(settings.clientIpHeader)?.trim();
  return value ? value : null;
}

/** The eight 16-bit groups of a valid IPv6 address ('::' expanded, a dotted IPv4 tail as two). */
function ipv6Groups(ip: string): number[] {
  const [address = ''] = ip.split('%');
  const groupsOf = (part: string) =>
    part === ''
      ? []
      : part.split(':').flatMap((group) => {
          if (!group.includes('.')) return [Number.parseInt(group, 16)];
          const [a = 0, b = 0, c = 0, d = 0] = group.split('.').map(Number);
          return [a * 256 + b, c * 256 + d];
        });
  const [head = '', tail] = address.split('::');
  const front = groupsOf(head);
  const back = tail === undefined ? [] : groupsOf(tail);
  const gap = tail === undefined ? 0 : 8 - front.length - back.length;
  return [...front, ...new Array<number>(gap).fill(0), ...back];
}

/**
 * The network one client controls: an IPv4 address as it is (also when written IPv4-mapped,
 * ::ffff:a.b.c.d), an IPv6 address cut to its /64, since a client usually has a whole /64.
 */
export function clientNetwork(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const groups = ipv6Groups(ip);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high = 0, low = 0] = groups.slice(6);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
}

/**
 * The per-client hold key: HMAC-SHA256 hex of the client's network (clientNetwork) keyed by
 * settings.clientKeySecret, never the IP itself. Null when clientIpHeader is off. Requests that
 * lack the header share one key, so they cannot dodge the cap.
 */
export function clientKeyFor(
  headers: HeaderSource,
  settings: Pick<HotelSettings, 'clientIpHeader' | 'clientKeySecret'>,
): string | null {
  if (!settings.clientIpHeader) return null;
  const secret = settings.clientKeySecret ?? '';
  if (secret.length < MIN_CLIENT_KEY_SECRET_LENGTH) {
    throw new Error('clientKeySecret is required when clientIpHeader is set');
  }
  const ip = readClientIp(headers, settings);
  const client = ip ? clientNetwork(ip) : 'unknown';
  return createHmac('sha256', secret).update(`thehotel-client:${client}`).digest('hex');
}
