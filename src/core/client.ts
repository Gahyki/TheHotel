import { createHmac } from 'node:crypto';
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

/**
 * The per-client hold key: HMAC-SHA256 hex of the client IP keyed by settings.clientKeySecret, never
 * the IP itself. Null when clientIpHeader is off. Requests that lack the header share one key, so
 * they cannot dodge the cap.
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
  const ip = readClientIp(headers, settings) ?? 'unknown';
  return createHmac('sha256', secret).update(`thehotel-client:${ip}`).digest('hex');
}
