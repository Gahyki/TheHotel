import type { SetInventoryInput } from '../admin/types.ts';
import type { PaymentInput } from '../booking/types.ts';
import type { Locale, Occupancy, Stay } from '../core/types.ts';
import { parseStay } from '../dates/calendar.ts';
import { isLocale } from '../i18n/locale.ts';
import type { ProviderReturn } from '../payments/port.ts';
import type { GuestInput } from '../profiles/types.ts';
import { Fields, type JsonObject } from './parse.ts';

/** POST /holds: { ratePlanId, checkIn, checkOut, adults, children?, rooms? }. */
export function holdInput(body: JsonObject): {
  ratePlanId: string;
  stay: Stay;
  occupancy: Occupancy;
} {
  const fields = new Fields(body);
  const ratePlanId = fields.uuid('ratePlanId');
  const occupancy = {
    adults: fields.integer('adults', undefined, 'OCCUPANCY_INVALID'),
    children: fields.integer('children', 0, 'OCCUPANCY_INVALID'),
    rooms: fields.integer('rooms', 1, 'OCCUPANCY_INVALID'),
  };
  fields.done();
  return {
    ratePlanId,
    stay: parseStay({ checkIn: body.checkIn, checkOut: body.checkOut }),
    occupancy,
  };
}

/** POST /bookings: { holdId, guest, payment, acceptTerms }; the guest's locale defaults to the request's. */
export function placeBookingInput(
  body: JsonObject,
  locale: Locale,
): { holdId: string; guest: GuestInput; payment: PaymentInput; acceptTerms: boolean } {
  const fields = new Fields(body);
  const holdId = fields.uuid('holdId');
  const guest = guestInput(fields, fields.object('guest', true), locale);
  const payment = paymentInput(fields, fields.object('payment', true));
  const acceptTerms = fields.boolean('acceptTerms', true);
  fields.done();
  return { holdId, guest, payment, acceptTerms };
}

/** POST /bookings/:id/payment: { payment?, providerReturn? }. */
export function retryInput(body: JsonObject): {
  payment?: PaymentInput;
  providerReturn?: ProviderReturn | null;
} {
  const fields = new Fields(body);
  const paymentBody = fields.object('payment');
  const payment = paymentBody ? paymentInput(fields, paymentBody) : undefined;
  const providerReturn = providerReturnInput(fields, body.providerReturn);
  fields.done();
  return {
    ...(payment ? { payment } : {}),
    ...(providerReturn !== undefined ? { providerReturn } : {}),
  };
}

/** POST /admin/bookings/:id/cancel: { reason? }; cancelBooking checks its length. */
export function cancelInput(body: JsonObject): { reason: string | null } {
  const fields = new Fields(body);
  const reason = fields.nullableString('reason') ?? null;
  fields.done();
  return { reason };
}

/** PUT /admin/inventory: { roomTypeId, from, to, total?, stopSell? }; setInventory checks the values. */
export function inventoryInput(body: JsonObject): SetInventoryInput {
  const fields = new Fields(body);
  const roomTypeId = fields.string('roomTypeId', true);
  const from = fields.string('from', true);
  const to = fields.string('to', true);
  const total = body.total === undefined ? undefined : fields.integer('total');
  const stopSell = fields.boolean('stopSell');
  fields.done();
  return {
    roomTypeId,
    from: from as SetInventoryInput['from'],
    to: to as SetInventoryInput['to'],
    ...(total !== undefined ? { total } : {}),
    ...(stopSell !== undefined ? { stopSell } : {}),
  };
}

/** Types only here and below; the services check the values (validateGuestInput, booking/inputs). */
function guestInput(parent: Fields, body: JsonObject, locale: Locale): GuestInput {
  const fields = parent.nested('guest', body);
  const guestLocale = fields.string('locale');
  if (guestLocale !== undefined && !isLocale(guestLocale)) fields.issue('locale');
  return {
    givenName: fields.string('givenName', true),
    familyName: fields.string('familyName', true),
    givenNameLatin: fields.nullableString('givenNameLatin') ?? null,
    familyNameLatin: fields.nullableString('familyNameLatin') ?? null,
    email: fields.string('email', true),
    phone: fields.string('phone', true),
    phoneCountry: fields.nullableString('phoneCountry') ?? null,
    locale: guestLocale !== undefined && isLocale(guestLocale) ? guestLocale : locale,
    marketingEmailConsent: fields.boolean('marketingEmailConsent') ?? false,
    specialRequests: fields.nullableString('specialRequests') ?? null,
  };
}

function paymentInput(parent: Fields, body: JsonObject): PaymentInput {
  const fields = parent.nested('payment', body);
  const method = fields.string('method', true);
  const token = fields.nullableString('token') ?? null;
  return { method: method as PaymentInput['method'], token };
}

/** The provider's return query as string pairs; null is passed on as null. */
function providerReturnInput(fields: Fields, value: unknown): ProviderReturn | null | undefined {
  if (value === undefined || value === null) return value;
  const valid =
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string');
  if (!valid) {
    fields.issue('providerReturn');
    return undefined;
  }
  return value as ProviderReturn;
}
