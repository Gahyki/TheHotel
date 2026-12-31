import type { HeaderSource } from '../core/client.ts';
import type {
  BookingStatus,
  CurrencyCode,
  IsoDate,
  LocalizedText,
  Money,
  TierKind,
  TimeZone,
} from '../core/types.ts';

export interface AdminPrincipal {
  id: string;
  displayName: string;
}

declare const verifiedAdmin: unique symbol;

/** A principal that passed requireAdmin. Only requireAdmin makes one, so an unguarded call is a type error. */
export type VerifiedAdmin = AdminPrincipal & { readonly [verifiedAdmin]: true };

/**
 * What a guard sees: the request headers. A standard Request fits, and so does the value of Next's
 * `await headers()` in a Server Component or Server Action.
 */
export interface AdminRequestContext {
  headers: HeaderSource;
}

/**
 * The single seam where real auth plugs in later. Return a principal to allow the request,
 * null to refuse it (403 ADMIN_ACCESS_DENIED). There is no default that allows. A guard should also
 * check the Host header against the hosts it serves, which defeats DNS rebinding.
 */
export type AdminGuard = (
  context: AdminRequestContext,
) => AdminPrincipal | null | Promise<AdminPrincipal | null>;

export interface AdminBookingFilter {
  propertyId?: string;
  statuses?: BookingStatus[];
  checkInFrom?: IsoDate;
  /** Exclusive. */
  checkInTo?: IsoDate;
  /** A booking reference or a guest email, either as typed (hyphens, full-width, any case). */
  search?: string;
  cursor?: string | null;
  limit?: number;
}

export interface AdminBookingRow {
  id: string;
  reference: string;
  status: BookingStatus;
  propertyId: string;
  propertySlug: string;
  roomTypeCode: string;
  checkIn: IsoDate;
  checkOut: IsoDate;
  nights: number;
  rooms: number;
  guestName: string | null;
  guestEmail: string | null;
  /** The booking's currency: total, paidAmount and refundedAmount are in its minor unit. */
  currency: CurrencyCode;
  total: Money;
  paidAmount: Money;
  refundedAmount: Money;
  /**
   * Staff settle it at the provider: no payment is open or unsettled, yet a kept booking is paid
   * less than its total (its capture failed), a cancelled one got back less than it is owed (its
   * refund failed) or still has an authorization no cancel_authorization released (the guest's
   * money stays reserved until it lapses at the provider); or a booking that is no longer pending
   * still has an authorize open or unsettled (the provider's lookups have not told whether the
   * guest paid; the resolver keeps asking); or the provider reported an authorize, capture or
   * refund for another amount or currency (amount_mismatch), even once undone.
   */
  paymentAttention: boolean;
  createdAt: Date;
}

export interface AdminPropertyRow {
  id: string;
  slug: string;
  name: LocalizedText;
  timezone: TimeZone;
  currency: CurrencyCode;
  roomTypes: Array<{
    id: string;
    code: string;
    name: LocalizedText;
    tierKind: TierKind;
    tierRank: number;
  }>;
}

export interface InventoryCalendarDay {
  date: IsoDate;
  /** False when no InventoryDay row exists (the night is not for sale). */
  exists: boolean;
  total: number;
  heldRooms: number;
  bookedRooms: number;
  available: number;
  stopSell: boolean;
}

export interface SetInventoryInput {
  roomTypeId: string;
  from: IsoDate;
  /** Exclusive. */
  to: IsoDate;
  total?: number;
  stopSell?: boolean;
}
