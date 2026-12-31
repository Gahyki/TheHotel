import { requireAdmin } from '../admin/guard.ts';
import type { VerifiedAdmin } from '../admin/types.ts';
import type { IsoDate, Locale, Occupancy, PolicySnapshot, Stay } from '../core/types.ts';
import { eachNight } from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { toJsonColumn } from '../db/json.ts';
import { type PaymentMethod, paymentIdempotencyKey } from '../payments/port.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { detectNameScript } from '../profiles/validation.ts';
import { fixtureId } from './ids.ts';

export interface BookingFixtureInput {
  /** Distinguishes bookings; the hold and booking ids are derived from it. */
  n: number;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  stay: Stay;
  occupancy?: Occupancy;
  guest: {
    email: string;
    givenName: string;
    familyName: string | null;
    givenNameLatin: string | null;
    familyNameLatin: string | null;
    phoneE164: string;
    phoneCountry: string;
    locale: Locale;
  };
  /** From quoteRatePlan (or a quote of the same shape); its currency is the booking's. */
  quote: PriceQuote;
  policy: { snapshot: PolicySnapshot; text: string };
  reference: string;
  /** 'card' by default; any id (the fixture does not check settings.paymentMethods). */
  paymentMethod?: PaymentMethod;
  confirmedAt: Date;
}

export interface BookingFixture {
  bookingId: string;
  holdId: string;
  guestProfileId: string;
}

/**
 * A confirmed, fully paid booking written the way the booking flow leaves it: a converted hold, one
 * booked NightAllocation per night (no expiry) and `allocated` raised on each night, in one
 * transaction. Its payment description is the reference. Every night needs an InventoryDay row
 * with room. For seeds and tests on a quiet database; it does not follow the writers' lock protocol.
 */
export async function insertBookingFixture(
  db: HotelDb,
  input: BookingFixtureInput,
): Promise<BookingFixture> {
  const occupancy = input.occupancy ?? { adults: 2, children: 0, rooms: 1 };
  const nights = eachNight(input.stay);
  const holdId = fixtureId('hold', input.n);
  const bookingId = fixtureId('booking', input.n);
  const method = input.paymentMethod ?? 'card';
  const { guest, quote, confirmedAt } = input;
  return db.transaction(async (tx) => {
    const orm = tx.orm.public;
    const existing = await orm.GuestProfile.where({ email: guest.email }).first();
    const profile =
      existing ??
      (await orm.GuestProfile.create({
        email: guest.email,
        givenName: guest.givenName,
        familyName: guest.familyName,
        nameScript: detectNameScript(`${guest.familyName ?? ''} ${guest.givenName}`),
        givenNameLatin: guest.givenNameLatin,
        familyNameLatin: guest.familyNameLatin,
        phoneE164: guest.phoneE164,
        phoneCountry: guest.phoneCountry,
        preferredLocale: guest.locale,
        termsAcceptedAt: confirmedAt,
      }));
    await orm.Hold.create({
      id: holdId,
      propertyId: input.propertyId,
      roomTypeId: input.roomTypeId,
      ratePlanId: input.ratePlanId,
      checkIn: input.stay.checkIn,
      checkOut: input.stay.checkOut,
      rooms: occupancy.rooms,
      adults: occupancy.adults,
      children: occupancy.children,
      quotedTotal: quote.total,
      quotedCurrency: quote.currency,
      policySnapshot: toJsonColumn(input.policy.snapshot),
      status: 'converted',
      expiresAt: confirmedAt,
    });
    await orm.Booking.create({
      id: bookingId,
      reference: input.reference,
      propertyId: input.propertyId,
      roomTypeId: input.roomTypeId,
      ratePlanId: input.ratePlanId,
      holdId,
      guestProfileId: profile.id,
      status: 'confirmed',
      checkIn: input.stay.checkIn,
      checkOut: input.stay.checkOut,
      checkInAt: new Date(input.policy.snapshot.checkInAt),
      nights: nights.length,
      rooms: occupancy.rooms,
      adults: occupancy.adults,
      children: occupancy.children,
      locale: guest.locale,
      guestGivenName: guest.givenName,
      guestFamilyName: guest.familyName,
      guestGivenNameLatin: guest.givenNameLatin,
      guestFamilyNameLatin: guest.familyNameLatin,
      guestEmail: guest.email,
      guestPhoneE164: guest.phoneE164,
      currency: quote.currency,
      roomSubtotal: quote.roomSubtotal,
      feeTotal: quote.feeTotal,
      taxAmount: quote.taxAmount,
      total: quote.total,
      taxIncluded: quote.taxIncluded,
      priceBreakdown: toJsonColumn(quote),
      policyText: input.policy.text,
      policyLocale: guest.locale,
      policySnapshot: toJsonColumn(input.policy.snapshot),
      paymentMethod: method,
      paymentDeadline: confirmedAt,
      paymentDescription: input.reference,
      paidAmount: quote.total,
      confirmedAt,
    });
    for (const date of nights) {
      const day = await orm.InventoryDay.where({ roomTypeId: input.roomTypeId, date })
        .forNoKeyUpdate()
        .first();
      if (!day) throw new Error(`no inventory for ${input.roomTypeId} on ${date}`);
      await orm.InventoryDay.where({ id: day.id }).updateFirst({
        allocated: day.allocated + occupancy.rooms,
      });
      await orm.NightAllocation.create({
        inventoryDayId: day.id,
        holdId,
        bookingId,
        date,
        rooms: occupancy.rooms,
        expiresAt: null,
      });
    }
    for (const operation of ['authorize', 'capture'] as const) {
      await orm.PaymentAttempt.create({
        bookingId,
        operation,
        attemptNo: 1,
        method,
        status: 'succeeded',
        amount: quote.total,
        currency: quote.currency,
        idempotencyKey: paymentIdempotencyKey(bookingId, operation, 1),
        providerReference: `fixture_${input.n}`,
        requestedAt: confirmedAt,
        completedAt: confirmedAt,
      });
    }
    await orm.GuestProfile.where({ id: profile.id }).updateFirst({ detailsBookingId: bookingId });
    return { bookingId, holdId, guestProfileId: profile.id };
  });
}

export interface InventoryDrift {
  inventoryDayId: string;
  date: IsoDate;
  allocated: number;
  unreleasedRooms: number;
}

/** Nights whose allocated differs from the rooms of their unreleased allocations. Empty means sound. */
export async function findInventoryDrift(db: HotelDb): Promise<InventoryDrift[]> {
  const plan = db.raw.sql`
    SELECT d."id" AS "inventoryDayId", d."date" AS "date", d."allocated" AS "allocated",
           COALESCE(SUM(a."rooms") FILTER (WHERE a."releasedAt" IS NULL), 0)::int4 AS "unreleasedRooms"
    FROM "public"."InventoryDay" d
    LEFT JOIN "public"."NightAllocation" a ON a."inventoryDayId" = d."id"
    GROUP BY d."id", d."date", d."allocated"
    HAVING d."allocated" <> COALESCE(SUM(a."rooms") FILTER (WHERE a."releasedAt" IS NULL), 0)
    ORDER BY d."date", d."id"`
    .returnsRow({
      inventoryDayId: 'pg/uuid@1',
      date: 'pg/date-string@1',
      allocated: 'pg/int4@1',
      unreleasedRooms: 'pg/int4@1',
    })
    .build();
  const rows = await db.query(plan);
  return rows.map((row) => ({ ...row, date: row.date as IsoDate }));
}

/** A principal that passed requireAdmin, for calling admin services in tests. */
export function createTestAdmin(): Promise<VerifiedAdmin> {
  return requireAdmin(() => ({ id: 'test-admin', displayName: 'Test admin' }), {
    headers: new Headers(),
  });
}
