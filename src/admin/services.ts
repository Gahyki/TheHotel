import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { IsoDate, Page } from '../core/types.ts';
import type {
  AdminBookingFilter,
  AdminBookingRow,
  AdminPropertyRow,
  InventoryCalendarDay,
  SetInventoryInput,
  VerifiedAdmin,
} from './types.ts';

export async function listBookingsForAdmin(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
  _filter: AdminBookingFilter,
): Promise<Page<AdminBookingRow>> {
  return notImplemented('listBookingsForAdmin');
}

export async function listPropertiesForAdmin(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
): Promise<AdminPropertyRow[]> {
  return notImplemented('listPropertiesForAdmin');
}

/** Read-only. Expired holds do not count as held. */
export async function getInventoryCalendar(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
  _query: { roomTypeId: string; from: IsoDate; to: IsoDate },
): Promise<InventoryCalendarDay[]> {
  return notImplemented('getInventoryCalendar');
}

/**
 * Creates missing InventoryDay rows (INSERT ... ON CONFLICT DO NOTHING), then in one transaction
 * locks [from, to) with lockInventoryDays, releases expired holds on them with releaseExpiredOnDays,
 * and updates total / stopSell. Lowering total below the rooms still in use is refused with
 * INVENTORY_BELOW_ALLOCATED (the inventory_day_no_oversell check, see violatesConstraint).
 */
export async function setInventory(
  _deps: HotelDeps,
  _admin: VerifiedAdmin,
  _input: SetInventoryInput,
): Promise<{ createdDays: number; updatedDays: number }> {
  return notImplemented('setInventory');
}
