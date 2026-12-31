import type { HotelSettings } from '../core/settings.ts';
import type {
  BookingStatus,
  IsoDate,
  Locale,
  LocalizedText,
  LocalTime,
  PolicySnapshot,
  PropertyAddress,
  TimeZone,
} from '../core/types.ts';
import { addressOf } from '../db/address.ts';
import type { HotelTx } from '../db/client.ts';
import { textOf, toJsonColumn } from '../db/json.ts';
import { formatAddress } from '../i18n/format.ts';
import { type I18n, i18nFor } from '../i18n/i18n.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { writesFamilyNameFirst } from '../profiles/validation.ts';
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
    paidAmount: number;
    cancellationFee: number | null;
  };
  property: {
    name: LocalizedText;
    address: PropertyAddress;
    timezone: TimeZone;
    checkInTime: LocalTime;
    checkOutTime: LocalTime;
  };
  roomTypeName: LocalizedText;
}

/**
 * The name an email greets the guest by: family name first with no space for a name written that
 * way (writesFamilyNameFirst: 山田太郎, 김민준), else given name first.
 */
export function greetingName(booking: MessageSource['booking']): string {
  const given = booking.guestGivenName ?? booking.guestGivenNameLatin ?? '';
  const family = booking.guestFamilyName ?? booking.guestFamilyNameLatin ?? '';
  return writesFamilyNameFirst(family, given) ? `${family}${given}` : `${given} ${family}`.trim();
}

/**
 * The address on one line for a reader of `locale`: the property's own form for that language
 * (addressForms, e.g. a romanized one under "en"), else the site's settings.formatPropertyAddress,
 * else formatAddress in DEFAULT_ADDRESS_ORDER (lines, locality, area, postal code: a neutral order,
 * not any country's). A site formatter that throws or gives no text gets formatAddress too: the
 * email is queued in the transaction that confirms a payment, which a bug in it must not undo.
 */
export function addressFor(
  address: PropertyAddress,
  locale: Locale,
  i18n: I18n,
  format: HotelSettings['formatPropertyAddress'] = null,
): string {
  return (
    i18n.localizeIfPresent(address.forms, locale) ??
    siteAddress(format, address, locale) ??
    formatAddress(address)
  );
}

function siteAddress(
  format: HotelSettings['formatPropertyAddress'],
  address: PropertyAddress,
  locale: Locale,
): string | null {
  if (!format) return null;
  try {
    const line: unknown = format(address, locale);
    return typeof line === 'string' && line.trim() !== '' ? line : null;
  } catch {
    return null;
  }
}

export function buildBookingMessagePayload(
  kind: MessageKind,
  source: MessageSource,
  i18n: I18n,
  formatPropertyAddress: HotelSettings['formatPropertyAddress'] = null,
): BookingMessagePayload {
  const { booking, property } = source;
  const { locale, quote } = booking;
  const localize = (text: LocalizedText) => i18n.localize(text, locale);
  const lines: BookingMessageLine[] = quote.lines.map((line) => ({
    kind: line.kind,
    code: line.code,
    name: line.name ? localize(line.name) : null,
    date: line.date,
    quantity: line.quantity,
    unitAmount: line.unitAmount,
    amount: line.amount,
  }));
  const cancelled = kind === 'booking_cancellation';
  return {
    version: 2,
    bookingId: booking.id,
    reference: booking.reference,
    status: booking.status,
    locale,
    guestName: greetingName(booking),
    propertyName: localize(property.name),
    propertyAddress: addressFor(property.address, locale, i18n, formatPropertyAddress),
    roomTypeName: localize(source.roomTypeName),
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
    checkInTime: property.checkInTime,
    checkOutTime: property.checkOutTime,
    timezone: property.timezone,
    nights: booking.nights,
    rooms: booking.rooms,
    adults: booking.adults,
    children: booking.children,
    currency: quote.currency,
    lines,
    roomSubtotal: quote.roomSubtotal,
    feeTotal: quote.feeTotal,
    taxAmount: quote.taxAmount,
    taxIncluded: quote.taxIncluded,
    total: quote.total,
    policyText: booking.policyText,
    cancellationFee: cancelled ? (booking.cancellationFee ?? 0) : null,
    refundAmount: cancelled
      ? Math.max(0, booking.paidAmount - (booking.cancellationFee ?? 0))
      : null,
  };
}

/**
 * Inside the booking transaction. Builds the BookingMessagePayload in the booking's locale (names,
 * address, price lines with fee and tax names, policy text, and the zone and check-in time of the
 * booking's policy snapshot). Idempotent: dedupeKey `${kind}:${bookingId}`. Skips bookings with no
 * guest email.
 */
export async function enqueueBookingMessage(
  tx: HotelTx,
  input: { kind: MessageKind; bookingId: string; now: Date },
  settings: Pick<HotelSettings, 'i18n'> & Partial<Pick<HotelSettings, 'formatPropertyAddress'>>,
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
  const payload = buildBookingMessagePayload(
    input.kind,
    {
      booking: {
        ...booking,
        locale,
        checkIn: booking.checkIn as IsoDate,
        checkOut: booking.checkOut as IsoDate,
        quote: booking.priceBreakdown as unknown as PriceQuote,
      },
      // The zone and check-in time the booking was made for, as its policy text names them.
      property: {
        name: textOf(property.name),
        address: addressOf(property),
        timezone: policy.timezone,
        checkInTime: policy.checkInTime,
        checkOutTime: property.checkOutTime,
      },
      roomTypeName: textOf(roomType.name),
    },
    i18nFor(settings),
    settings.formatPropertyAddress,
  );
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
