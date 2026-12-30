import type { LocalizedText } from '../core/types.ts';

export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A value object of plain data (PriceQuote, PolicySnapshot, PaymentAction) as a jsonb column value. */
export function toJsonColumn(value: object): JsonValue {
  return value as JsonValue;
}

/**
 * A LocalizedText column as read: jsonb the database checked is an object of strings keyed by
 * locale (the *_text checks), so it is typed here, not checked again.
 */
export function textOf(value: JsonValue): LocalizedText {
  return value as unknown as LocalizedText;
}

/** textOf for a nullable LocalizedText column. */
export function textOrNull(value: JsonValue | null): LocalizedText | null {
  return value === null ? null : textOf(value);
}
