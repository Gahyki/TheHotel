import type { HotelDeps } from '../core/deps.ts';
import type { BookingStatus, IsoDate, Locale, LocalTime, Yen } from '../core/types.ts';
import type { PriceLineKind } from '../pricing/types.ts';

export type MessageKind = 'booking_confirmation' | 'booking_cancellation';
/** 'cancelled': never sent because the guest's data was erased first. */
export type MessageStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';

/** Everything a template needs, already in the guest's language where it is text. */
export interface BookingMessagePayload {
  version: 1;
  bookingId: string;
  reference: string;
  status: BookingStatus;
  locale: Locale;
  guestName: string;
  propertyName: string;
  propertyAddress: string;
  roomTypeName: string;
  checkIn: IsoDate;
  checkOut: IsoDate;
  checkInTime: LocalTime;
  checkOutTime: LocalTime;
  timezone: 'Asia/Tokyo';
  nights: number;
  rooms: number;
  adults: number;
  children: number;
  currency: 'JPY';
  /** The booking's price lines in quote order. */
  lines: BookingMessageLine[];
  roomSubtotalYen: Yen;
  feesYen: Yen;
  taxYen: Yen;
  /** Tax-inclusive. */
  totalYen: Yen;
  policyText: string;
  cancellationFeeYen: Yen | null;
  refundYen: Yen | null;
}

/** A PriceLine with its name already in the guest's language. */
export interface BookingMessageLine {
  kind: PriceLineKind;
  code: string;
  /** The fee's name on fee lines; null on room nights and tax, which the template labels. */
  name: string | null;
  date: IsoDate | null;
  quantity: number;
  unitYen: Yen;
  amountYen: Yen;
}

export interface OutboundMessageView {
  id: string;
  kind: MessageKind;
  status: MessageStatus;
  locale: Locale;
  toEmail: string;
  bookingId: string | null;
  payload: BookingMessagePayload;
  attempts: number;
  availableAt: Date;
  createdAt: Date;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** The consumer's mail sender (SMTP, an email API, or a local file sink in development). */
export interface MailTransport {
  send(email: OutgoingEmail): Promise<void>;
}

/** The consumer owns email copy and branding; TheHotel supplies the data. */
export type RenderMessage = (
  message: OutboundMessageView,
) => OutgoingEmail | Promise<OutgoingEmail>;

export interface DeliveryDeps extends HotelDeps {
  transport: MailTransport;
  render: RenderMessage;
}

export interface DeliverOptions {
  limit?: number;
  /** Deliver only this booking's messages (e.g. from the consumer's after-response hook). */
  bookingId?: string;
  maxAttempts?: number;
  retryDelayMinutes?: number;
}

export interface DeliverResult {
  sent: number;
  retried: number;
  failed: number;
}
