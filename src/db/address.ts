import type { PropertyAddress } from '../core/types.ts';
import { type JsonValue, textOrNull } from './json.ts';

/** The address columns of a Property row. */
export function addressOf(property: {
  countryCode: string;
  postalCode: string | null;
  administrativeArea: string | null;
  locality: string | null;
  addressLine1: string;
  addressLine2: string | null;
  addressForms: JsonValue | null;
}): PropertyAddress {
  return {
    countryCode: property.countryCode,
    postalCode: property.postalCode,
    administrativeArea: property.administrativeArea,
    locality: property.locality,
    addressLine1: property.addressLine1,
    addressLine2: property.addressLine2,
    forms: textOrNull(property.addressForms),
  };
}
