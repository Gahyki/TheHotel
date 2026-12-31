import pg from 'pg';
import type { IsoDate, PolicySnapshot, Stay } from '../core/types.ts';
import { localToInstant, nightsBetween } from '../dates/calendar.ts';
import type { HotelDb, HotelTx } from '../db/client.ts';
import { toJsonColumn } from '../db/json.ts';
import { paymentIdempotencyKey } from '../payments/port.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { insertBookingFixture } from '../testing/bookings.ts';
import { buildPropertyFixture, FIXTURE_TIME_ZONE } from '../testing/fixtures.ts';
import { fixtureId } from '../testing/ids.ts';
import { TEST_I18N } from '../testing/settings.ts';
import type { GuestInput, ValidGuest } from './types.ts';
import { validateGuestInput } from './validation.ts';

// Shared by the profile DB tests (store.db.test.ts, erase.db.test.ts).

export const d = (value: string) => value as IsoDate;

export function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('fixture shape');
  return value;
}

/** 王小明 (Wang Xiaoming) from China, at `email`. */
export function guest(email: string, overrides: Partial<GuestInput> = {}): ValidGuest {
  return validateGuestInput(
    {
      givenName: '小明',
      familyName: '王',
      givenNameLatin: 'Xiaoming',
      familyNameLatin: 'Wang',
      email,
      phone: '+86 138 0013 8000',
      locale: 'zh-CN',
      ...overrides,
    },
    TEST_I18N,
  );
}

/** One night in April 2028, by n mod 28. */
export function stayFor(n: number): Stay {
  const day = String(1 + (n % 28)).padStart(2, '0');
  const next = String(2 + (n % 28)).padStart(2, '0');
  return { checkIn: d(`2028-04-${day}`), checkOut: d(`2028-04-${next}`) };
}

function quoteFor(stay: Stay): PriceQuote {
  const nights = nightsBetween(stay.checkIn, stay.checkOut);
  return {
    version: 1,
    currency: 'USD',
    nights,
    rooms: 1,
    lines: [],
    roomSubtotal: 30_000 * nights,
    feeTotal: 0,
    taxableAmount: 30_000 * nights,
    taxAmount: 3_000 * nights,
    total: 33_000 * nights,
    taxName: { en: 'Tax' },
    taxBasisPoints: 1000,
    taxIncluded: false,
    taxRounding: 'floor',
  };
}

/** A property fixture and bookings on its first room type, with references starting `prefix`. */
export function profileProperty(n: number, prefix: string) {
  const fixture = buildPropertyFixture({ n });
  const roomType = present(fixture.roomTypes[0]);
  const ratePlan = present(fixture.ratePlans[0]);
  const ids = { propertyId: fixture.property.id, roomTypeId: roomType.id, ratePlanId: ratePlan.id };
  const policyFor = (stay: Stay): { snapshot: PolicySnapshot; text: string } => ({
    snapshot: {
      version: 1,
      refundable: true,
      policyCode: fixture.policy.code,
      rules: fixture.policy.rules,
      timezone: FIXTURE_TIME_ZONE,
      checkIn: stay.checkIn,
      checkInTime: '15:00',
      checkInAt: localToInstant(stay.checkIn, '15:00', FIXTURE_TIME_ZONE).toISOString(),
    },
    text: 'Free cancellation until 48 hours before check-in.',
  });

  /** A confirmed booking as the booking flow leaves it. */
  function book(db: HotelDb, n: number, who: ValidGuest, confirmedAt: Date, stay = stayFor(n)) {
    return insertBookingFixture(db, {
      n,
      ...ids,
      stay,
      guest: { ...who },
      quote: quoteFor(stay),
      policy: policyFor(stay),
      reference: `${prefix}${n}`,
      confirmedAt,
    });
  }

  /** What placeBooking's first transaction writes after ensureProfileForBooking. */
  async function insertPendingBooking(tx: HotelTx, n: number, profileId: string, who: ValidGuest) {
    const orm = tx.orm.public;
    const stay = stayFor(n);
    const quote = quoteFor(stay);
    const policy = policyFor(stay);
    const now = new Date('2028-02-25T01:00:00.000Z');
    const reference = `${prefix}PENDING${n}`;
    const hold = await orm.Hold.create({
      id: fixtureId('hold', n),
      ...ids,
      ...stay,
      rooms: 1,
      adults: 2,
      children: 0,
      quotedTotal: quote.total,
      quotedCurrency: quote.currency,
      policySnapshot: toJsonColumn(policy.snapshot),
      status: 'active',
      expiresAt: new Date(now.getTime() + 15 * 60_000),
    });
    const booking = await orm.Booking.create({
      id: fixtureId('booking', n),
      reference,
      ...ids,
      holdId: hold.id,
      guestProfileId: profileId,
      status: 'pending',
      ...stay,
      checkInAt: new Date(policy.snapshot.checkInAt),
      nights: 1,
      rooms: 1,
      adults: 2,
      children: 0,
      locale: who.locale,
      guestGivenName: who.givenName,
      guestFamilyName: who.familyName,
      guestGivenNameLatin: who.givenNameLatin,
      guestFamilyNameLatin: who.familyNameLatin,
      guestEmail: who.email,
      guestPhoneE164: who.phoneE164,
      currency: quote.currency,
      roomSubtotal: quote.roomSubtotal,
      feeTotal: 0,
      taxAmount: quote.taxAmount,
      total: quote.total,
      taxIncluded: false,
      priceBreakdown: toJsonColumn(quote),
      policyText: policy.text,
      policyLocale: who.locale,
      policySnapshot: toJsonColumn(policy.snapshot),
      paymentMethod: 'card',
      paymentDeadline: new Date(now.getTime() + 20 * 60_000),
      paymentDescription: reference,
    });
    await orm.PaymentAttempt.create({
      bookingId: booking.id,
      operation: 'authorize',
      attemptNo: 1,
      method: 'card',
      status: 'pending',
      amount: quote.total,
      currency: quote.currency,
      idempotencyKey: paymentIdempotencyKey(booking.id, 'authorize', 1),
      requestedAt: now,
    });
    return booking.id;
  }

  return { fixture, roomTypeId: roomType.id, book, insertPendingBooking };
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export async function withClient<T>(
  url: string,
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export function waitForLockWaiters(url: string, count: number): Promise<void> {
  return withClient(url, async (client) => {
    for (let i = 0; i < 400; i++) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`fewer than ${count} transactions waiting on a lock`);
  });
}
