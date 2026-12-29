import pg from 'pg';
import { beforeAll, expect, it } from 'vitest';
import { resolveSettings } from '../core/settings.ts';
import type { IsoDate, PolicySnapshot, Stay } from '../core/types.ts';
import { hotelLocalToInstant, nightsBetween } from '../dates/calendar.ts';
import type { HotelDb, HotelTx } from '../db/client.ts';
import { toJsonColumn } from '../db/json.ts';
import { runTransaction } from '../db/tx.ts';
import { paymentIdempotencyKey } from '../payments/port.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { insertBookingFixture } from '../testing/bookings.ts';
import { createTestClock } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
} from '../testing/fixtures.ts';
import { fixtureId } from '../testing/ids.ts';
import { describeDb } from '../testing/vitest.ts';
import {
  ensureProfileForBooking,
  eraseProfile,
  findProfileByEmail,
  getProfile,
  getStayHistory,
  refreshProfileFromBooking,
} from './store.ts';
import type { GuestInput, ValidGuest } from './types.ts';
import { validateGuestInput } from './validation.ts';

const d = (value: string) => value as IsoDate;
const fixture = buildPropertyFixture({ n: 32 });
const roomType = present(fixture.roomTypes[0]);
const ratePlan = present(fixture.ratePlans[0]);

function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('fixture shape');
  return value;
}

function guest(email: string, overrides: Partial<GuestInput> = {}): ValidGuest {
  return validateGuestInput({
    givenName: '小明',
    familyName: '王',
    givenNameLatin: 'Xiaoming',
    familyNameLatin: 'Wang',
    email,
    phone: '+86 138 0013 8000',
    locale: 'zh-CN',
    ...overrides,
  });
}

/** Everything that identifies the default guest, as it could appear in any column. */
const NEEDLES = ['+8613800138000', '13800138000', '王', '小明', 'Wang', 'Xiaoming'];

function quoteFor(stay: Stay): PriceQuote {
  const nights = nightsBetween(stay.checkIn, stay.checkOut);
  return {
    version: 1,
    currency: 'JPY',
    nights,
    rooms: 1,
    lines: [],
    roomSubtotalYen: 30_000 * nights,
    feesYen: 0,
    taxableYen: 30_000 * nights,
    taxYen: 3_000 * nights,
    totalYen: 33_000 * nights,
    taxBasisPoints: 1000,
    taxRounding: 'floor',
  };
}

function policyFor(stay: Stay): { snapshot: PolicySnapshot; text: string } {
  return {
    snapshot: {
      version: 1,
      refundable: true,
      policyCode: fixture.policy.code,
      rules: fixture.policy.rules,
      timezone: 'Asia/Tokyo',
      checkIn: stay.checkIn,
      checkInTime: '15:00',
      checkInAt: hotelLocalToInstant(stay.checkIn, '15:00').toISOString(),
    },
    text: 'Free cancellation until 48 hours before check-in.',
  };
}

function stayFor(n: number): Stay {
  const day = String(1 + (n % 28)).padStart(2, '0');
  const next = String(2 + (n % 28)).padStart(2, '0');
  return { checkIn: d(`2028-04-${day}`), checkOut: d(`2028-04-${next}`) };
}

function book(db: HotelDb, n: number, who: ValidGuest, confirmedAt: Date) {
  const stay = stayFor(n);
  return insertBookingFixture(db, {
    n,
    propertyId: fixture.property.id,
    roomTypeId: roomType.id,
    ratePlanId: ratePlan.id,
    stay,
    guest: { ...who },
    quote: quoteFor(stay),
    policy: policyFor(stay),
    reference: `ERASE${n}`,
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
  const hold = await orm.Hold.create({
    id: fixtureId('hold', n),
    propertyId: fixture.property.id,
    roomTypeId: roomType.id,
    ratePlanId: ratePlan.id,
    ...stay,
    rooms: 1,
    adults: 2,
    children: 0,
    quotedTotalYen: quote.totalYen,
    status: 'active',
    expiresAt: new Date(now.getTime() + 15 * 60_000),
  });
  const booking = await orm.Booking.create({
    id: fixtureId('booking', n),
    reference: `ERASEPENDING${n}`,
    propertyId: fixture.property.id,
    roomTypeId: roomType.id,
    ratePlanId: ratePlan.id,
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
    roomSubtotalYen: quote.roomSubtotalYen,
    feesYen: 0,
    taxYen: quote.taxYen,
    totalYen: quote.totalYen,
    priceBreakdown: toJsonColumn(quote),
    policyText: policy.text,
    policyLocale: who.locale,
    policySnapshot: toJsonColumn(policy.snapshot),
    paymentMethod: 'card',
  });
  await orm.PaymentAttempt.create({
    bookingId: booking.id,
    operation: 'authorize',
    attemptNo: 1,
    method: 'card',
    status: 'pending',
    amountYen: quote.totalYen,
    idempotencyKey: paymentIdempotencyKey(booking.id, 'authorize', 1),
    requestedAt: now,
  });
  return booking.id;
}

function message(
  db: HotelDb,
  bookingId: string,
  who: ValidGuest,
  key: string,
  values: { status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled'; lastError?: string },
) {
  return db.orm.public.OutboundMessage.create({
    kind: 'booking_confirmation',
    dedupeKey: `${key}:${bookingId}`,
    locale: who.locale,
    toEmail: who.email,
    bookingId,
    payload: {
      version: 1,
      bookingId,
      guestName: `${who.familyName}${who.givenName}`,
      guestNameLatin: `${who.givenNameLatin} ${who.familyNameLatin}`,
      phone: who.phoneE164,
    },
    availableAt: new Date('2028-02-25T01:00:00.000Z'),
    ...values,
  });
}

/** Fills each attempt of a booking with provider data that repeats the guest's details. */
function leakIntoAttempts(db: HotelDb, bookingId: string, who: ValidGuest) {
  const customer = { email: who.email, name: `${who.givenNameLatin} ${who.familyNameLatin}` };
  return db.orm.public.PaymentAttempt.where({ bookingId }).updateAndCount({
    providerResponse: {
      customer,
      phone: who.phoneE164,
      holder: `${who.familyName}${who.givenName}`,
    },
    errorMessage: `card holder ${who.familyName}${who.givenName} (${who.email})`,
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function withClient<T>(url: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

function waitForLockWaiters(url: string, count: number): Promise<void> {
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

/** Every check constraint of the schema that some row breaks. */
function brokenChecks(url: string): Promise<string[]> {
  return withClient(url, async (client) => {
    const { rows } = await client.query<{ name: string; tbl: string; def: string }>(
      `SELECT c.conname AS name, c.conrelid::regclass::text AS tbl, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c WHERE c.contype = 'c' AND c.connamespace = 'public'::regnamespace`,
    );
    expect(rows.map((row) => row.name).join(' ')).toMatch(/guest_profile_anonymized/);
    const broken: string[] = [];
    for (const row of rows) {
      const expression = row.def.replace(/^CHECK /, '');
      const result = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${row.tbl} WHERE NOT ${expression}`,
      );
      if ((result.rows[0]?.n ?? 0) > 0) broken.push(row.name);
    }
    return broken;
  });
}

/** The profile's row, its bookings, their messages and attempts, each as JSON text. */
function rowsOf(url: string, profileId: string): Promise<string[]> {
  return withClient(url, async (client) => {
    const { rows } = await client.query<{ json: string }>(
      `SELECT to_jsonb(p)::text AS json FROM "public"."GuestProfile" p WHERE p."id" = $1
       UNION ALL
       SELECT to_jsonb(b)::text FROM "public"."Booking" b WHERE b."guestProfileId" = $1
       UNION ALL
       SELECT to_jsonb(m)::text FROM "public"."OutboundMessage" m
         JOIN "public"."Booking" b ON b."id" = m."bookingId" WHERE b."guestProfileId" = $1
       UNION ALL
       SELECT to_jsonb(a)::text FROM "public"."PaymentAttempt" a
         JOIN "public"."Booking" b ON b."id" = a."bookingId" WHERE b."guestProfileId" = $1`,
      [profileId],
    );
    return rows.map((row) => row.json);
  });
}

function leaks(rows: string[], needles: string[]): string[] {
  return needles.filter((needle) => rows.some((row) => row.includes(needle)));
}

describeDb('eraseProfile', (database) => {
  const clock = createTestClock();
  const deps = () => ({ db: database().db, clock, settings: resolveSettings() });

  beforeAll(async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: d('2028-04-01'),
      to: d('2028-05-01'),
      total: 50,
    });
  });

  it('deletes a profile without bookings', async () => {
    const { db, url } = database();
    const profile = await runTransaction(db, (tx) =>
      ensureProfileForBooking(tx, guest('nobooking@example.com')),
    );
    expect(await eraseProfile(deps(), profile.id)).toBe('deleted');
    await expect(getProfile(deps(), profile.id)).rejects.toMatchObject({
      code: 'PROFILE_NOT_FOUND',
    });
    expect(await findProfileByEmail(deps(), 'nobooking@example.com')).toBeNull();
    expect(await brokenChecks(url)).toEqual([]);
    await expect(eraseProfile(deps(), profile.id)).rejects.toMatchObject({
      code: 'PROFILE_NOT_FOUND',
    });
    await expect(eraseProfile(deps(), 'nope')).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
  });

  it('anonymizes a profile with bookings, their emails and payment records', async () => {
    const { db, url } = database();
    const who = guest('erase@example.com', { marketingEmailConsent: true });
    const confirmedAt = clock.now();
    const first = await book(db, 1, who, confirmedAt);
    const second = await book(db, 2, who, confirmedAt);
    const profileId = first.guestProfileId;
    await db.orm.public.GuestProfile.where({ id: profileId }).updateFirst({
      nameScript: 'han',
      marketingEmailConsent: true,
      marketingEmailConsentAt: confirmedAt,
    });
    await db.orm.public.Booking.where({ id: first.bookingId }).updateFirst({
      specialRequests: '王小明 arrives late, call +8613800138000',
    });
    await db.orm.public.Booking.where({ id: second.bookingId }).updateFirst({
      status: 'cancelled',
      cancelledAt: confirmedAt,
      cancelledBy: 'admin',
      cancellationCode: 'staff_cancelled',
      cancellationReason: 'Wang Xiaoming phoned to cancel',
      cancellationFeeYen: 0,
    });
    await message(db, first.bookingId, who, 'pending', { status: 'pending' });
    await message(db, first.bookingId, who, 'sent', { status: 'sent' });
    await message(db, second.bookingId, who, 'failed', {
      status: 'failed',
      lastError: `mailbox ${who.email} is full`,
    });
    await message(db, second.bookingId, who, 'cancelled', { status: 'cancelled' });
    await leakIntoAttempts(db, first.bookingId, who);
    await db.orm.public.PaymentAttempt.create({
      bookingId: second.bookingId,
      operation: 'authorize',
      attemptNo: 2,
      method: 'kakao_pay',
      status: 'declined',
      amountYen: 33_000,
      idempotencyKey: paymentIdempotencyKey(second.bookingId, 'authorize', 2),
      declineCode: 'wallet_cancelled',
      errorMessage: `${who.givenNameLatin} cancelled at the wallet`,
      providerResponse: { buyer: who.email },
      providerReturn: { pg_token: 'token', partner_user_id: who.email },
      action: { type: 'redirect', url: `https://pay.example.test/?tel=${who.phoneE164}` },
      requestedAt: confirmedAt,
      completedAt: confirmedAt,
    });
    const other = guest('keep@example.com', {
      givenName: '민준',
      familyName: '김',
      givenNameLatin: 'Minjun',
      familyNameLatin: 'Kim',
      phone: '010-1234-5678',
      phoneCountry: 'KR',
      locale: 'ko',
    });
    const kept = await book(db, 3, other, confirmedAt);
    await message(db, kept.bookingId, other, 'pending', { status: 'pending' });
    await leakIntoAttempts(db, kept.bookingId, other);
    const before = await rowsOf(url, profileId);
    expect(before).toHaveLength(1 + 2 + 4 + 5);
    expect(leaks(before, [...NEEDLES, who.email])).toEqual([...NEEDLES, who.email]);

    clock.advance({ days: 1 });
    expect(await eraseProfile(deps(), profileId)).toBe('anonymized');
    const now = clock.now();

    expect(await brokenChecks(url)).toEqual([]);
    const after = await rowsOf(url, profileId);
    expect(after).toHaveLength(before.length);
    expect(leaks(after, [...NEEDLES, who.email])).toEqual([]);
    const keptRows = await rowsOf(url, kept.guestProfileId);
    expect(
      leaks(keptRows, ['keep@example.com', '+821012345678', '김', '민준', 'Minjun']),
    ).toHaveLength(5);

    expect(await getProfile(deps(), profileId)).toMatchObject({
      email: null,
      givenName: null,
      familyName: null,
      nameScript: null,
      givenNameLatin: null,
      familyNameLatin: null,
      phoneE164: null,
      phoneCountry: null,
      preferredLocale: 'zh-CN',
      marketingEmailConsent: false,
      marketingEmailConsentAt: null,
      termsAcceptedAt: confirmedAt,
      detailsBookingId: second.bookingId,
      anonymizedAt: now,
    });
    const bookings = await db.orm.public.Booking.where({ guestProfileId: profileId })
      .orderBy((b) => b.reference.asc())
      .all();
    expect(
      bookings.map((b) => [
        b.status,
        b.anonymizedAt,
        b.totalYen,
        b.paidYen,
        b.checkIn,
        b.cancellationCode,
      ]),
    ).toEqual([
      ['confirmed', now, 33_000, 33_000, '2028-04-02', null],
      ['cancelled', now, 33_000, 33_000, '2028-04-03', 'staff_cancelled'],
    ]);
    expect(bookings.map((b) => [b.specialRequests, b.cancellationReason, b.locale])).toEqual([
      [null, null, 'zh-CN'],
      [null, null, 'zh-CN'],
    ]);
    const messages = await db.orm.public.OutboundMessage.where((m) =>
      m.bookingId.in([first.bookingId, second.bookingId]),
    )
      .orderBy((m) => m.dedupeKey.asc())
      .all();
    expect(messages.map((m) => [m.dedupeKey.split(':')[0], m.status])).toEqual([
      ['cancelled', 'cancelled'],
      ['failed', 'failed'],
      ['pending', 'cancelled'],
      ['sent', 'sent'],
    ]);
    for (const m of messages) {
      expect([m.toEmail, m.payload, m.lastError, m.redactedAt]).toEqual([null, {}, null, now]);
    }
    const attempts = await withClient(url, (client) =>
      client.query(
        `SELECT "status", "amountYen", "declineCode", "errorMessage", "action",
                "providerResponse" IS NULL AS "noResponse", "providerReturn" IS NULL AS "noReturn"
         FROM "public"."PaymentAttempt" WHERE "bookingId" = ANY($1::uuid[]) ORDER BY "idempotencyKey"`,
        [[first.bookingId, second.bookingId]],
      ),
    );
    expect(attempts.rows).toHaveLength(5);
    for (const row of attempts.rows) {
      expect(row).toMatchObject({
        errorMessage: null,
        action: null,
        noResponse: true,
        noReturn: true,
      });
    }
    expect(attempts.rows.map((row) => row.status).sort()).toEqual([
      'declined',
      'succeeded',
      'succeeded',
      'succeeded',
      'succeeded',
    ]);
    expect(attempts.rows.find((row) => row.status === 'declined')?.declineCode).toBe(
      'wallet_cancelled',
    );

    expect(
      (await getStayHistory(deps(), profileId)).map((entry) => entry.bookingId).sort(),
    ).toEqual([first.bookingId, second.bookingId].sort());
    expect(await findProfileByEmail(deps(), who.email)).toBeNull();
    const fresh = await runTransaction(db, (tx) => ensureProfileForBooking(tx, who));
    expect(fresh.id).not.toBe(profileId);
    expect(fresh.email).toBe(who.email);
  });

  it('erases again without moving the first erasure', async () => {
    const { db } = database();
    const who = guest('twice@example.com');
    const booked = await book(db, 4, who, clock.now());
    await message(db, booked.bookingId, who, 'sent', { status: 'sent' });
    expect(await eraseProfile(deps(), booked.guestProfileId)).toBe('anonymized');
    const erasedAt = clock.now();
    clock.advance({ hours: 1 });
    expect(await eraseProfile(deps(), booked.guestProfileId)).toBe('anonymized');
    expect((await getProfile(deps(), booked.guestProfileId)).anonymizedAt).toEqual(erasedAt);
    const booking = await db.orm.public.Booking.where({ id: booked.bookingId }).first();
    expect(booking?.anonymizedAt).toEqual(erasedAt);
    const sent = await db.orm.public.OutboundMessage.where({ bookingId: booked.bookingId }).first();
    expect(sent?.redactedAt).toEqual(erasedAt);
  });

  it('refuses with CONFLICT while an email is sending, a payment is unsettled or a booking is pending', async () => {
    const { db, url } = database();
    const who = guest('busy@example.com');
    const booked = await book(db, 5, who, clock.now());
    const profileId = booked.guestProfileId;
    const sending = await message(db, booked.bookingId, who, 'sending', { status: 'sending' });
    const authorize = db.orm.public.PaymentAttempt.where({
      idempotencyKey: paymentIdempotencyKey(booked.bookingId, 'authorize', 1),
    });
    const expectConflict = async (reason: string) => {
      await expect(eraseProfile(deps(), profileId)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { reason },
      });
      expect(leaks(await rowsOf(url, profileId), [who.email])).toEqual([who.email]);
    };

    await expectConflict('message_sending');
    await db.orm.public.OutboundMessage.where({ id: sending.id }).updateFirst({ status: 'sent' });
    for (const values of [
      { status: 'pending' as const },
      {
        status: 'requires_action' as const,
        action: { type: 'qr', data: 'https://qr.example.test' },
      },
      { status: 'timed_out' as const },
      { status: 'failed' as const, retryable: true },
    ]) {
      await authorize.updateFirst({ retryable: false, action: null, ...values });
      await expectConflict('payment_in_progress');
    }
    await authorize.updateFirst({ status: 'succeeded', retryable: false, action: null });
    await db.orm.public.Booking.where({ id: booked.bookingId }).updateFirst({
      status: 'pending',
      confirmedAt: null,
    });
    await expectConflict('booking_pending');
    await db.orm.public.Booking.where({ id: booked.bookingId }).updateFirst({
      status: 'confirmed',
      confirmedAt: clock.now(),
    });

    await authorize.updateFirst({ status: 'failed', retryable: false, errorCode: 'card_error' });
    await db.orm.public.PaymentAttempt.create({
      bookingId: booked.bookingId,
      operation: 'authorize',
      attemptNo: 2,
      method: 'card',
      status: 'declined',
      amountYen: 33_000,
      idempotencyKey: paymentIdempotencyKey(booked.bookingId, 'authorize', 2),
      requestedAt: clock.now(),
    });
    await message(db, booked.bookingId, who, 'failed', { status: 'failed' });
    expect(await eraseProfile(deps(), profileId)).toBe('anonymized');
  });

  it('reads messages and attempts under lock, so a claim or a settle in flight counts', async () => {
    const { db, url } = database();
    const who = guest('inflight-erase@example.com');
    const booked = await book(db, 10, who, clock.now());
    const pending = await message(db, booked.bookingId, who, 'pending', { status: 'pending' });
    const refusesDuring = async (change: (tx: HotelTx) => Promise<unknown>, reason: string) => {
      const changed = deferred();
      const commit = deferred();
      const writer = db.transaction(async (tx) => {
        await change(tx);
        changed.resolve();
        await commit.promise;
      });
      await changed.promise;
      let erasureDone = false;
      const erasure = eraseProfile(deps(), booked.guestProfileId).finally(() => {
        erasureDone = true;
      });
      await waitForLockWaiters(url, 1);
      expect(erasureDone).toBe(false);
      commit.resolve();
      await writer;
      await expect(erasure).rejects.toMatchObject({ code: 'CONFLICT', details: { reason } });
    };
    await refusesDuring(
      (tx) =>
        tx.orm.public.OutboundMessage.where({ id: pending.id }).updateFirst({
          status: 'sending',
          claimedAt: clock.now(),
        }),
      'message_sending',
    );
    await db.orm.public.OutboundMessage.where({ id: pending.id }).updateFirst({ status: 'sent' });
    await refusesDuring(
      (tx) =>
        tx.orm.public.PaymentAttempt.where({
          bookingId: booked.bookingId,
          operation: 'capture',
        }).updateFirst({ status: 'timed_out' }),
      'payment_in_progress',
    );
    expect(leaks(await rowsOf(url, booked.guestProfileId), [who.email])).toEqual([who.email]);
  });

  it('waits for a first booking under way, then refuses with CONFLICT', async () => {
    const { db, url } = database();
    const who = guest('racing@example.com');
    const existing = await runTransaction(db, (tx) => ensureProfileForBooking(tx, who));
    const ensured = deferred();
    const proceed = deferred();
    const booking = runTransaction(db, async (tx) => {
      const profile = await ensureProfileForBooking(tx, who);
      ensured.resolve();
      await proceed.promise;
      return insertPendingBooking(tx, 601, profile.id, who);
    });
    await ensured.promise;
    let erasureDone = false;
    const erasure = eraseProfile(deps(), existing.id).finally(() => {
      erasureDone = true;
    });
    await waitForLockWaiters(url, 1);
    expect(erasureDone).toBe(false);
    proceed.resolve();
    const bookingId = await booking;
    await expect(erasure).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'booking_started' },
    });
    const stored = await db.orm.public.Booking.where({ id: bookingId }).first();
    expect(stored).toMatchObject({ guestProfileId: existing.id, guestEmail: who.email });
    expect((await getProfile(deps(), existing.id)).email).toBe(who.email);
  });

  it('gives a booking that starts during an erasure a new profile', async () => {
    const { db, url } = database();
    const who = guest('during@example.com');
    const booked = await book(db, 7, who, clock.now());
    const sent = await message(db, booked.bookingId, who, 'sent', { status: 'sent' });
    const locked = deferred();
    const unlock = deferred();
    const blocker = db.transaction(async (tx) => {
      await tx.orm.public.OutboundMessage.where({ id: sent.id }).forUpdate().first();
      locked.resolve();
      await unlock.promise;
    });
    await locked.promise;
    const erasure = eraseProfile(deps(), booked.guestProfileId);
    await waitForLockWaiters(url, 1);
    let bookingDone = false;
    const newBooking = runTransaction(db, (tx) => ensureProfileForBooking(tx, who)).finally(() => {
      bookingDone = true;
    });
    await waitForLockWaiters(url, 2);
    expect(bookingDone).toBe(false);
    unlock.resolve();
    await blocker;
    expect(await erasure).toBe('anonymized');
    const fresh = await newBooking;
    expect(fresh.id).not.toBe(booked.guestProfileId);
    expect(fresh).toMatchObject({ email: who.email, givenName: '小明', anonymizedAt: null });
    expect((await getProfile(deps(), booked.guestProfileId)).email).toBeNull();
    expect(await brokenChecks(url)).toEqual([]);
  });

  it('locks Hold rows before the profile, so it waits behind a confirmation without deadlock', async () => {
    const { db, url } = database();
    const who = guest('confirming@example.com');
    const booked = await book(db, 8, who, clock.now());
    const holdLocked = deferred();
    const finish = deferred();
    const conversion = db.transaction(async (tx) => {
      await tx.orm.public.Hold.where({ id: booked.holdId }).forNoKeyUpdate().first();
      holdLocked.resolve();
      await finish.promise;
      await refreshProfileFromBooking(tx, {
        profileId: booked.guestProfileId,
        bookingId: booked.bookingId,
        guest: { ...who, marketingEmailConsent: true },
        now: clock.now(),
      });
    });
    await holdLocked.promise;
    const erasure = eraseProfile(deps(), booked.guestProfileId);
    await waitForLockWaiters(url, 1);
    const probe = await db.transaction((tx) =>
      tx.orm.public.GuestProfile.where({ id: booked.guestProfileId })
        .forNoKeyUpdate({ nowait: true })
        .first(),
    );
    expect(probe?.email).toBe(who.email);
    finish.resolve();
    await conversion;
    expect(await erasure).toBe('anonymized');
    expect(leaks(await rowsOf(url, booked.guestProfileId), [...NEEDLES, who.email])).toEqual([]);
    expect((await getProfile(deps(), booked.guestProfileId)).marketingEmailConsent).toBe(false);
  });

  it('lets parallel erasures of one profile finish', async () => {
    const { db, url } = database();
    const who = guest('parallel-erase@example.com');
    const booked = await book(db, 9, who, clock.now());
    const outcomes = await Promise.all(
      Array.from({ length: 4 }, () => eraseProfile(deps(), booked.guestProfileId)),
    );
    expect(outcomes).toEqual(['anonymized', 'anonymized', 'anonymized', 'anonymized']);
    const lone = await runTransaction(db, (tx) =>
      ensureProfileForBooking(tx, guest('parallel-delete@example.com')),
    );
    const deletions = await Promise.allSettled(
      Array.from({ length: 4 }, () => eraseProfile(deps(), lone.id)),
    );
    expect(deletions.filter((result) => result.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: 'deleted' },
    ]);
    for (const result of deletions.filter((r) => r.status === 'rejected')) {
      expect(result.reason).toMatchObject({ code: 'PROFILE_NOT_FOUND' });
    }
    expect(await brokenChecks(url)).toEqual([]);
  });
});
