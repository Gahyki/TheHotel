import { and, or } from '@prisma/orm-postgres/orm-client';
import { normalizeBookingReference } from '../booking/reference.ts';
import type { HotelDeps } from '../core/deps.ts';
import { type FieldIssue, HotelError, validationError } from '../core/errors.ts';
import {
  BOOKING_STATUSES,
  type BookingStatus,
  type IsoDate,
  type Page,
  type Stay,
} from '../core/types.ts';
import { eachNight, isIsoDate, nightsBetween } from '../dates/calendar.ts';
import { violatesConstraint } from '../db/errors.ts';
import { runTransaction } from '../db/tx.ts';
import { lockInventoryDays, releaseExpiredOnDays } from '../inventory/locking.ts';
import { normalizeEmail } from '../profiles/validation.ts';
import { compareText, isStorableText, isUuid } from '../search/views.ts';
import { decodeBookingCursor, encodeBookingCursor, staffGuestName } from './rows.ts';
import type {
  AdminBookingFilter,
  AdminBookingRow,
  AdminPropertyRow,
  InventoryCalendarDay,
  SetInventoryInput,
  VerifiedAdmin,
} from './types.ts';

const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;
const MAX_CALENDAR_NIGHTS = 366;
const MAX_SET_NIGHTS = 731;
const MAX_ROOMS_PER_NIGHT = 10_000;

/** Paid less than a kept booking's total, or refunded less than a cancelled one owes back. */
function moneyOutOfStep(row: {
  status: BookingStatus;
  totalYen: number;
  paidYen: number;
  refundedYen: number;
  cancellationFeeYen: number | null;
}): boolean {
  if (row.status === 'pending') return false;
  if (row.status === 'cancelled') {
    return row.refundedYen < row.paidYen - (row.cancellationFeeYen ?? 0);
  }
  return row.paidYen < row.totalYen;
}

/**
 * Newest first. `search` matches a reference as a guest may type it (normalizeBookingReference) or
 * a guest email (normalizeEmail: full-width folded, lower case).
 */
export async function listBookingsForAdmin(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
  filter: AdminBookingFilter,
): Promise<Page<AdminBookingRow>> {
  const { propertyId, statuses, checkInFrom, checkInTo } = filter;
  const limit = filter.limit ?? DEFAULT_PAGE;
  const issues: FieldIssue[] = [];
  if (propertyId !== undefined && !isUuid(propertyId)) {
    issues.push({ path: 'propertyId', code: 'VALIDATION_FAILED' });
  }
  if (statuses?.some((status) => !(BOOKING_STATUSES as readonly string[]).includes(status))) {
    issues.push({ path: 'status', code: 'VALIDATION_FAILED' });
  }
  if (checkInFrom !== undefined && !isIsoDate(checkInFrom)) {
    issues.push({ path: 'checkInFrom', code: 'DATE_INVALID' });
  }
  if (checkInTo !== undefined && !isIsoDate(checkInTo)) {
    issues.push({ path: 'checkInTo', code: 'DATE_INVALID' });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
    issues.push({ path: 'limit', code: 'VALIDATION_FAILED' });
  }
  if (filter.search !== undefined && !isStorableText(filter.search)) {
    issues.push({ path: 'search', code: 'VALIDATION_FAILED' });
  }
  const cursor = filter.cursor ? decodeBookingCursor(filter.cursor) : null;
  if (filter.cursor && !cursor) issues.push({ path: 'cursor', code: 'VALIDATION_FAILED' });
  if (issues.length > 0) throw validationError(issues);
  const search = filter.search?.trim() ?? '';
  const rows = await deps.db.orm.public.Booking.orderBy([
    (booking) => booking.createdAt.desc(),
    (booking) => booking.id.desc(),
  ])
    .with((q) => propertyId !== undefined && q.where({ propertyId }))
    .with(
      (q) => statuses !== undefined && statuses.length > 0 && q.where((b) => b.status.in(statuses)),
    )
    .with((q) => checkInFrom && q.where((b) => b.checkIn.gte(checkInFrom)))
    .with((q) => checkInTo && q.where((b) => b.checkIn.lt(checkInTo)))
    .with(
      (q) =>
        search &&
        q.where((b) =>
          or(
            b.reference.eq(normalizeBookingReference(search) ?? search.toUpperCase()),
            b.guestEmail.eq(normalizeEmail(search)),
          ),
        ),
    )
    .with((q) => cursor !== null && q.cursor(cursor))
    .include('property', (property) => property.select('slug'))
    .include('roomType', (roomType) => roomType.select('code'))
    .include('payments', (payments) =>
      payments
        .where((a) =>
          or(
            a.status.in(['pending', 'requires_action', 'timed_out']),
            and(a.status.eq('failed'), a.retryable.eq(true)),
          ),
        )
        .select('id'),
    )
    .limit(limit + 1)
    .all();
  const items = rows.slice(0, limit).map(
    (row): AdminBookingRow => ({
      id: row.id,
      reference: row.reference,
      status: row.status,
      propertyId: row.propertyId,
      propertySlug: row.property?.slug ?? '',
      roomTypeCode: row.roomType?.code ?? '',
      checkIn: row.checkIn as IsoDate,
      checkOut: row.checkOut as IsoDate,
      nights: row.nights,
      rooms: row.rooms,
      guestName: staffGuestName(row),
      guestEmail: row.guestEmail,
      totalYen: row.totalYen,
      paidYen: row.paidYen,
      refundedYen: row.refundedYen,
      paymentAttention: row.payments.length === 0 && moneyOutOfStep(row),
      createdAt: row.createdAt,
    }),
  );
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeBookingCursor(last) : null,
  };
}

/** Every property (active or not) by slug, with its room types top tier first. */
export async function listPropertiesForAdmin(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
): Promise<AdminPropertyRow[]> {
  const properties = await deps.db.orm.public.Property.orderBy((property) => property.slug.asc())
    .include('roomTypes', (roomTypes) => roomTypes.include('tier'))
    .all();
  return properties.map((property) => ({
    id: property.id,
    slug: property.slug,
    name: property.name,
    roomTypes: property.roomTypes
      .sort((a, b) => a.tier.rank - b.tier.rank || compareText(a.code, b.code))
      .map((room) => ({
        id: room.id,
        code: room.code,
        name: room.name,
        tierKind: room.tierKind,
        tierRank: room.tier.rank,
      })),
  }));
}

/** Read-only. Expired holds do not count as held. */
export async function getInventoryCalendar(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
  query: { roomTypeId: string; from: IsoDate; to: IsoDate },
): Promise<InventoryCalendarDay[]> {
  const range = parseRange(query, MAX_CALENDAR_NIGHTS);
  await assertRoomType(deps, query.roomTypeId);
  const orm = deps.db.orm.public;
  const days = await orm.InventoryDay.where({ roomTypeId: query.roomTypeId })
    .where((day) => day.date.gte(range.checkIn))
    .where((day) => day.date.lt(range.checkOut))
    .all();
  const dayIds = days.map((day) => day.id);
  const allocations =
    dayIds.length === 0
      ? []
      : await orm.NightAllocation.where((row) => row.inventoryDayId.in(dayIds))
          .where({ releasedAt: null })
          .select('inventoryDayId', 'rooms', 'bookingId', 'expiresAt')
          .all();
  const now = deps.clock.now().getTime();
  const use = new Map<string, { held: number; booked: number }>();
  for (const row of allocations) {
    const entry = use.get(row.inventoryDayId) ?? { held: 0, booked: 0 };
    if (row.bookingId !== null) entry.booked += row.rooms;
    else if (row.expiresAt !== null && row.expiresAt.getTime() > now) entry.held += row.rooms;
    use.set(row.inventoryDayId, entry);
  }
  const byDate = new Map(days.map((day) => [day.date, day]));
  return eachNight(range).map((date): InventoryCalendarDay => {
    const day = byDate.get(date);
    if (!day) {
      return {
        date,
        exists: false,
        total: 0,
        heldRooms: 0,
        bookedRooms: 0,
        available: 0,
        stopSell: false,
      };
    }
    const { held, booked } = use.get(day.id) ?? { held: 0, booked: 0 };
    return {
      date,
      exists: true,
      total: day.total,
      heldRooms: held,
      bookedRooms: booked,
      available: day.stopSell ? 0 : Math.max(0, day.total - held - booked),
      stopSell: day.stopSell,
    };
  });
}

/**
 * Creates missing InventoryDay rows with no rooms (INSERT ... ON CONFLICT DO NOTHING), then in one
 * transaction locks [from, to) with lockInventoryDays, releases expired holds on them with
 * releaseExpiredOnDays, and updates total / stopSell. Lowering total below the rooms still in use is
 * refused with INVENTORY_BELOW_ALLOCATED (the inventory_day_no_oversell check, see
 * violatesConstraint); a refused call leaves no night for sale that was not before.
 */
export async function setInventory(
  deps: HotelDeps,
  _admin: VerifiedAdmin,
  input: SetInventoryInput,
): Promise<{ createdDays: number; updatedDays: number }> {
  const range = parseRange(input, MAX_SET_NIGHTS);
  const { total, stopSell } = input;
  const issues: FieldIssue[] = [];
  if (
    total !== undefined &&
    (!Number.isInteger(total) || total < 0 || total > MAX_ROOMS_PER_NIGHT)
  ) {
    issues.push({ path: 'total', code: 'VALIDATION_FAILED' });
  }
  if (stopSell !== undefined && typeof stopSell !== 'boolean') {
    issues.push({ path: 'stopSell', code: 'VALIDATION_FAILED' });
  }
  if (total === undefined && stopSell === undefined) {
    issues.push({ path: 'total', code: 'VALIDATION_FAILED' });
  }
  if (issues.length > 0) throw validationError(issues);
  await assertRoomType(deps, input.roomTypeId);
  const dates = eachNight(range);
  const createdDays = await deps.db.orm.public.InventoryDay.createAndCount(
    dates.map((date) => ({ roomTypeId: input.roomTypeId, date, total: 0, stopSell: false })),
    { onConflict: 'skip', conflictOn: ['roomTypeId', 'date'] },
  );
  const changes = {
    ...(total !== undefined ? { total } : {}),
    ...(stopSell !== undefined ? { stopSell } : {}),
  };
  try {
    const updated = await runTransaction(deps.db, async (tx) => {
      const days = await lockInventoryDays(tx, input.roomTypeId, dates);
      await releaseExpiredOnDays(tx, days, deps.clock.now());
      const ids = days.map((day) => day.id);
      return tx.orm.public.InventoryDay.where((day) => day.id.in(ids)).updateAndCount(changes);
    });
    return { createdDays, updatedDays: updated - createdDays };
  } catch (error) {
    if (violatesConstraint(error, 'inventory_day_no_oversell')) {
      throw new HotelError(
        'INVENTORY_BELOW_ALLOCATED',
        'Total is below the rooms held or booked on a night',
        { roomTypeId: input.roomTypeId, from: range.checkIn, to: range.checkOut, total },
      );
    }
    throw error;
  }
}

function parseRange(input: { from: unknown; to: unknown }, maxNights: number): Stay {
  const issues: FieldIssue[] = [];
  if (!isIsoDate(input.from)) issues.push({ path: 'from', code: 'DATE_INVALID' });
  if (!isIsoDate(input.to)) issues.push({ path: 'to', code: 'DATE_INVALID' });
  if (issues.length > 0) throw new HotelError('DATE_INVALID', 'Invalid dates', { issues });
  const range = { checkIn: input.from as IsoDate, checkOut: input.to as IsoDate };
  const nights = nightsBetween(range.checkIn, range.checkOut);
  if (nights < 1 || nights > maxNights) {
    throw validationError(
      [{ path: 'to', code: 'VALIDATION_FAILED' }],
      `The range covers 1 to ${maxNights} nights`,
    );
  }
  return range;
}

async function assertRoomType(deps: HotelDeps, roomTypeId: string): Promise<void> {
  const found =
    isUuid(roomTypeId) &&
    (await deps.db.orm.public.RoomType.where({ id: roomTypeId }).select('id').first()) !== null;
  if (!found) throw new HotelError('ROOM_TYPE_NOT_FOUND', 'Room type not found', { roomTypeId });
}
