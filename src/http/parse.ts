import { type ErrorCode, type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import type { Occupancy } from '../core/types.ts';
import { DEFAULT_OCCUPANCY } from '../search/occupancy.ts';
import { isUuid } from '../search/views.ts';

const MAX_BODY_BYTES = 64 * 1024;

export type JsonObject = Record<string, unknown>;

/** True for `application/json`, with or without parameters such as charset. */
export function isJsonRequest(request: Request): boolean {
  const type = request.headers.get('content-type') ?? '';
  return type.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

/**
 * The JSON object body (UTF-8, at most 64 KiB, read no further); an empty body is `{}`. Anything else
 * is VALIDATION_FAILED on `body`.
 */
export async function readJsonObject(request: Request): Promise<JsonObject> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) throw bodyError();
  let value: unknown;
  try {
    const text = await readText(request);
    if (text.trim() === '') return {};
    value = JSON.parse(text);
  } catch {
    throw bodyError();
  }
  if (!isObject(value)) throw bodyError();
  return value;
}

async function readText(request: Request): Promise<string> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw bodyError();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function bodyError(): HotelError {
  return validationError([{ path: 'body', code: 'VALIDATION_FAILED' }], 'Expected a JSON object');
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Collects field issues, then throws them together. */
export class Fields {
  private readonly source: JsonObject;
  private readonly prefix: string;
  private readonly issues: FieldIssue[];

  constructor(source: JsonObject, prefix = '', issues: FieldIssue[] = []) {
    this.source = source;
    this.prefix = prefix;
    this.issues = issues;
  }

  issue(name: string, code: ErrorCode = 'VALIDATION_FAILED'): void {
    this.issues.push({ path: `${this.prefix}${name}`, code });
  }

  string(name: string): string | undefined;
  string(name: string, required: true): string;
  string(name: string, required = false): string | undefined {
    const value = this.source[name];
    if (value === undefined && !required) return undefined;
    if (typeof value !== 'string') {
      this.issue(name);
      return '';
    }
    return value;
  }

  nullableString(name: string): string | null | undefined {
    const value = this.source[name];
    if (value === null) return null;
    return this.string(name);
  }

  boolean(name: string): boolean | undefined;
  boolean(name: string, required: true): boolean;
  boolean(name: string, required = false): boolean | undefined {
    const value = this.source[name];
    if (value === undefined && !required) return undefined;
    if (typeof value !== 'boolean') {
      this.issue(name);
      return false;
    }
    return value;
  }

  integer(name: string, fallback?: number, code: ErrorCode = 'VALIDATION_FAILED'): number {
    const value = this.source[name];
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      this.issue(name, code);
      return Number.NaN;
    }
    return value;
  }

  uuid(name: string): string {
    const value = this.source[name];
    if (!isUuid(value)) {
      this.issue(name);
      return '';
    }
    return value;
  }

  object(name: string): JsonObject | undefined;
  object(name: string, required: true): JsonObject;
  object(name: string, required = false): JsonObject | undefined {
    const value = this.source[name];
    if (value === undefined && !required) return undefined;
    if (!isObject(value)) {
      this.issue(name);
      return {};
    }
    return value;
  }

  /** The value as it came, for fields a service validates itself. */
  raw(name: string): unknown {
    return this.source[name];
  }

  /** Fields of a nested object; their issues are thrown with this object's. */
  nested(name: string, value: JsonObject): Fields {
    return new Fields(value, `${this.prefix}${name}.`, this.issues);
  }

  done(): void {
    if (this.issues.length > 0) throw validationError(this.issues);
  }
}

/** Query string values: absent is undefined, empty counts as absent. */
export function queryValue(query: URLSearchParams, name: string): string | undefined {
  const value = query.get(name);
  return value === null || value === '' ? undefined : value;
}

/** A whole number from the query; anything else is NaN, for the service to refuse. */
export function queryInteger(
  query: URLSearchParams,
  name: string,
  fallback?: number,
): number | undefined {
  const value = queryValue(query, name);
  if (value === undefined) return fallback;
  return /^-?\d{1,9}$/.test(value) ? Number(value) : Number.NaN;
}

/** adults, children and rooms from the query, each defaulting to DEFAULT_OCCUPANCY's. */
export function queryOccupancy(query: URLSearchParams): Occupancy {
  return {
    adults: queryInteger(query, 'adults', DEFAULT_OCCUPANCY.adults) as number,
    children: queryInteger(query, 'children', DEFAULT_OCCUPANCY.children) as number,
    rooms: queryInteger(query, 'rooms', DEFAULT_OCCUPANCY.rooms) as number,
  };
}

/** A path id that is not a uuid names no row: the route's not-found error. */
export function pathId(value: string, code: ErrorCode): string {
  if (!isUuid(value)) throw new HotelError(code, 'Not found');
  return value;
}
