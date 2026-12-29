import type { HotelDeps } from '../core/deps.ts';
import { notImplemented } from '../core/errors.ts';
import type { IsoDate, Page } from '../core/types.ts';
import type {
  AdminBookingFilter,
  AdminBookingRow,
  AdminPropertyRow,
  InventoryCalendarDay,
  SetInventoryInput,
} from './types.ts';

export async function listBookingsForAdmin(
  _deps: HotelDeps,
  _filter: AdminBookingFilter,
): Promise<Page<AdminBookingRow>> {
  return notImplemented('listBookingsForAdmin');
}

export async function listPropertiesForAdmin(_deps: HotelDeps): Promise<AdminPropertyRow[]> {
  return notImplemented('listPropertiesForAdmin');
}

/** Read-only. Expired holds do not count as held. */
export async function getInventoryCalendar(
  _deps: HotelDeps,
  _query: { roomTypeId: string; from: IsoDate; to: IsoDate },
): Promise<InventoryCalendarDay[]> {
  return notImplemented('getInventoryCalendar');
}

/**
 * Creates missing InventoryDay rows and updates total / stopSell for [from, to). Lowering total below
 * allocated is refused with INVENTORY_BELOW_ALLOCATED (the database check guarantees it).
 */
export async function setInventory(
  _deps: HotelDeps,
  _input: SetInventoryInput,
): Promise<{ createdDays: number; updatedDays: number }> {
  return notImplemented('setInventory');
}
