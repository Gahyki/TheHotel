import type {
  BookingStatus,
  IsoDate,
  Locale,
  LocalizedText,
  LocalTime,
  PolicySnapshot,
} from '../core/types.ts';
import type { HotelTx } from '../db/client.ts';
import { toJsonColumn } from '../db/json.ts';
import { localize } from '../i18n/locale.ts';
import type { PriceQuote } from '../pricing/types.ts';
import type { BookingMessageLine, BookingMessagePayload, MessageKind } from './types.ts';

export interface MessageSource {
  booking: {
    id: string;
    reference: string;
    status: BookingStatus;
    locale: Locale;
    guestGivenName: string | null;
    guestFamilyName: string | null;
    guestGivenNameLatin: string | null;
    guestFamilyNameLatin: string | null;
    checkIn: IsoDate;
    checkOut: IsoDate;
    nights: number;
    rooms: number;
    adults: number;
    children: number;
    quote: PriceQuote;
    policyText: string;
    paidYen: number;
    cancellationFeeYen: number | null;
  };
  property: {
    name: LocalizedText;
    postalCode: string;
    prefecture: string;
    municipality: string;
    streetAddress: string;
    building: string | null;
    romanizedAddress: string;
    checkInTime: LocalTime;
    checkOutTime: LocalTime;
  };
  roomTypeName: LocalizedText;
}

const FAMILY_FIRST =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}]+$/u;

/**
 * The name an email greets the guest by: a name whose letters are all Han, kana or Hangul (山田太郎,
 * 山田はなこ, 김민준) family name first with no space, as written there; every other (Latin, Cyrillic,
 * Thai, Greek, or mixed with one of them) given name first.
 */
export function greetingName(booking: MessageSource['booking']): string {
  const given = booking.guestGivenName ?? booking.guestGivenNameLatin ?? '';
  const family = booking.guestFamilyName ?? booking.guestFamilyNameLatin ?? '';
  return FAMILY_FIRST.test(`${family}${given}`) ? `${family}${given}` : `${given} ${family}`.trim();
}

/** Readers of Japanese and Chinese get the address in Japanese; everyone else the romanized one. */
function address(property: MessageSource['property'], locale: Locale): string {
  if (locale === 'en' || locale === 'ko') return property.romanizedAddress;
  const building = property.building ? ` ${property.building}` : '';
  return `〒${property.postalCode} ${property.prefecture}${property.municipality}${property.streetAddress}${building}`;
}

export function buildBookingMessagePayload(
  kind: MessageKind,
  source: MessageSource,
): BookingMessagePayload {
  const { booking, property } = source;
  const { locale, quote } = booking;
  const lines: BookingMessageLine[] = quote.lines.map((line) => ({
    kind: line.kind,
    code: line.code,
    name: line.name ? localize(line.name, locale) : null,
    date: line.date,
    quantity: line.quantity,
    unitYen: line.unitYen,
    amountYen: line.amountYen,
  }));
  const cancelled = kind === 'booking_cancellation';
  return {
    version: 1,
    bookingId: booking.id,
    reference: booking.reference,
    status: booking.status,
    locale,
    guestName: greetingName(booking),
    propertyName: localize(property.name, locale),
    propertyAddress: address(property, locale),
    roomTypeName: localize(source.roomTypeName, locale),
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
    checkInTime: property.checkInTime,
    checkOutTime: property.checkOutTime,
    timezone: 'Asia/Tokyo',
    nights: booking.nights,
    rooms: booking.rooms,
    adults: booking.adults,
    children: booking.children,
    currency: 'JPY',
    lines,
    roomSubtotalYen: quote.roomSubtotalYen,
    feesYen: quote.feesYen,
    taxYen: quote.taxYen,
    totalYen: quote.totalYen,
    policyText: booking.policyText,
    cancellationFeeYen: cancelled ? (booking.cancellationFeeYen ?? 0) : null,
    refundYen: cancelled ? Math.max(0, booking.paidYen - (booking.cancellationFeeYen ?? 0)) : null,
  };
}

/**
 * Inside the booking transaction. Builds the BookingMessagePayload in the booking's locale (names,
 * address, price lines with fee names, policy text, and the check-in time of the booking's policy
 * snapshot). Idempotent: dedupeKey `${kind}:${bookingId}`. Skips bookings with no guest email.
 */
export async function enqueueBookingMessage(
  tx: HotelTx,
  input: { kind: MessageKind; bookingId: string; now: Date },
): Promise<void> {
  const orm = tx.orm.public;
  const booking = await orm.Booking.where({ id: input.bookingId }).first();
  if (!booking) throw new Error(`booking ${input.bookingId} not found`);
  if (!booking.guestEmail) return;
  const property = await orm.Property.where({ id: booking.propertyId }).first();
  const roomType = await orm.RoomType.where({ id: booking.roomTypeId }).select('name').first();
  if (!property || !roomType) throw new Error(`booking ${booking.id} lost its property`);
  const locale = booking.locale as Locale;
  const policy = booking.policySnapshot as unknown as PolicySnapshot;
  const payload = buildBookingMessagePayload(input.kind, {
    booking: {
      ...booking,
      locale,
      checkIn: booking.checkIn as IsoDate,
      checkOut: booking.checkOut as IsoDate,
      quote: booking.priceBreakdown as unknown as PriceQuote,
    },
    // The check-in time the booking was made for, as its policy text names it.
    property: { ...property, checkInTime: policy.checkInTime },
    roomTypeName: roomType.name,
  });
  await orm.OutboundMessage.createAndCount(
    [
      {
        kind: input.kind,
        status: 'pending',
        dedupeKey: `${input.kind}:${booking.id}`,
        locale,
        toEmail: booking.guestEmail,
        bookingId: booking.id,
        payload: toJsonColumn(payload),
        availableAt: input.now,
      },
    ],
    { onConflict: 'skip' },
  );
}
