import type { BookingStatus, IsoDate, LocalizedText, TierKind, Yen } from '../core/types.ts';

export interface AdminPrincipal {
  id: string;
  displayName: string;
}

/**
 * The single seam where real auth plugs in later. Return a principal to allow the request,
 * null to refuse it (403 ADMIN_ACCESS_DENIED). There is no default that allows.
 */
export type AdminGuard = (
  request: Request,
) => AdminPrincipal | null | Promise<AdminPrincipal | null>;

export interface AdminBookingFilter {
  propertyId?: string;
  statuses?: BookingStatus[];
  checkInFrom?: IsoDate;
  /** Exclusive. */
  checkInTo?: IsoDate;
  /** Matches a booking reference exactly or a guest email (normalized). */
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
  totalYen: Yen;
  paidYen: Yen;
  createdAt: Date;
}

export interface AdminPropertyRow {
  id: string;
  slug: string;
  name: LocalizedText;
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
