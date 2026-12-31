import type { HotelDeps } from '../core/deps.ts';
import type {
  BookingStatus,
  CurrencyCode,
  IsoDate,
  Locale,
  LocalTime,
  Money,
  TimeZone,
} from '../core/types.ts';
import type { PriceLineKind } from '../pricing/types.ts';

export type MessageKind = 'booking_confirmation' | 'booking_cancellation';
/** 'cancelled': never sent because the guest's data was erased first. */
export type MessageStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';

/** Everything a template needs, already in the guest's language where it is text. */
export interface BookingMessagePayload {
  /** Stored as OutboundMessage.payload; a new shape gets a new version. */
  version: 1;
  bookingId: string;
  reference: string;
  status: BookingStatus;
  locale: Locale;
  guestName: string;
  propertyName: string;
  /**
   * The address on one line, fixed when the message is queued: the property's form for the guest's
   * locale (addressForms) when it has one, else settings.formatPropertyAddress, else formatAddress
   * in DEFAULT_ADDRESS_ORDER, which is a neutral order and not any country's. A site gives each
   * property a form for every language it emails in, or passes formatPropertyAddress.
   */
  propertyAddress: string;
  roomTypeName: string;
  checkIn: IsoDate;
  checkOut: IsoDate;
  checkInTime: LocalTime;
  checkOutTime: LocalTime;
  /** The property's IANA zone: the dates and times above are local to it. */
  timezone: TimeZone;
  nights: number;
  rooms: number;
  adults: number;
  children: number;
  /** ISO 4217: every amount below is in its minor unit (formatMoney). */
  currency: CurrencyCode;
  /** The booking's price lines in quote order. */
  lines: BookingMessageLine[];
  roomSubtotal: Money;
  feeTotal: Money;
  taxAmount: Money;
  /** True when the room and fee lines include the tax (taxAmount is then part of total). */
  taxIncluded: boolean;
  /** What the guest pays. */
  total: Money;
  policyText: string;
  cancellationFee: Money | null;
  refundAmount: Money | null;
}

/** A PriceLine with its name already in the guest's language. */
export interface BookingMessageLine {
  kind: PriceLineKind;
  code: string;
  /** The fee's or tax's name; null on room nights, which the template labels. */
  name: string | null;
  date: IsoDate | null;
  quantity: number;
  unitAmount: Money;
  amount: Money;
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
