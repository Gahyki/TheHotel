export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A value object of plain data (PriceQuote, PolicySnapshot, PaymentAction) as a jsonb column value. */
export function toJsonColumn(value: object): JsonValue {
  return value as JsonValue;
}
