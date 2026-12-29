import { createHash } from 'node:crypto';
import type { HotelSettings } from './settings.ts';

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
 * The per-client hold key: SHA-256 hex of the client IP, never the IP itself. Null when
 * clientIpHeader is off. Requests that lack the header share one key, so they cannot dodge the cap.
 */
export function clientKeyFor(
  headers: HeaderSource,
  settings: Pick<HotelSettings, 'clientIpHeader'>,
): string | null {
  if (!settings.clientIpHeader) return null;
  const ip = readClientIp(headers, settings) ?? 'unknown';
  return createHash('sha256').update(`thehotel-client:${ip}`).digest('hex');
}
