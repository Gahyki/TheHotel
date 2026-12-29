import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { resolveSettings } from '../core/settings.ts';
import type { IsoDate, PolicySnapshot, Stay } from '../core/types.ts';
import { hotelLocalToInstant, nightsBetween } from '../dates/calendar.ts';
import { createHotelDb, type HotelDb, type HotelTx } from '../db/client.ts';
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
  updateMarketingConsent,
  updateProfile,
} from './store.ts';
import type { GuestInput, ValidGuest } from './types.ts';
import { validateGuestInput } from './validation.ts';

const d = (value: string) => value as IsoDate;
const fixture = buildPropertyFixture({ n: 31 });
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

function book(db: HotelDb, n: number, who: ValidGuest, stay: Stay, confirmedAt: Date) {
  return insertBookingFixture(db, {
    n,
    propertyId: fixture.property.id,
    roomTypeId: roomType.id,
    ratePlanId: ratePlan.id,
    stay,
    guest: { ...who },
    quote: quoteFor(stay),
    policy: policyFor(stay),
    reference: `PROFILE${n}`,
    confirmedAt,
  });
}

/** What placeBooking's first transaction writes after ensureProfileForBooking. */
async function insertPendingBooking(tx: HotelTx, n: number, profileId: string, who: ValidGuest) {
  const orm = tx.orm.public;
  const stay = { checkIn: d('2028-03-20'), checkOut: d('2028-03-21') };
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
    reference: `PENDING${n}`,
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForLockWaiters(url: string, count: number): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (let i = 0; i < 400; i++) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`fewer than ${count} transactions waiting on a lock`);
  } finally {
    await client.end();
  }
}

async function profileRows(db: HotelDb, email: string) {
  return db.orm.public.GuestProfile.where({ email }).all();
}

describeDb('guest profiles', (database) => {
  const clock = createTestClock();
  const deps = () => ({ db: database().db, clock, settings: resolveSettings() });
  const ensure = (who: ValidGuest) =>
    runTransaction(database().db, (tx) => ensureProfileForBooking(tx, who));
  const refresh = (input: Parameters<typeof refreshProfileFromBooking>[1]) =>
    runTransaction(database().db, (tx) => refreshProfileFromBooking(tx, input));

  beforeAll(async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: d('2028-02-01'),
      to: d('2028-05-01'),
      total: 50,
    });
  });

  describe('ensureProfileForBooking', () => {
    it('creates a profile with names, phone and locale but no consent or terms', async () => {
      const profile = await ensure(guest('Wang@Example.com', { marketingEmailConsent: true }));
      expect(profile).toMatchObject({
        email: 'wang@example.com',
        givenName: '小明',
        familyName: '王',
        nameScript: 'han',
        givenNameLatin: 'Xiaoming',
        familyNameLatin: 'Wang',
        phoneE164: '+8613800138000',
        phoneCountry: 'CN',
        preferredLocale: 'zh-CN',
        marketingEmailConsent: false,
        marketingEmailConsentAt: null,
        termsAcceptedAt: null,
        detailsBookingId: null,
        anonymizedAt: null,
      });
      expect(Object.keys(profile).sort()).toEqual(
        Object.keys(await getProfile(deps(), profile.id)).sort(),
      );
    });

    it('is idempotent across email case', async () => {
      const first = await findProfileByEmail(deps(), 'wang@example.com');
      const again = await ensure(guest(' WANG@example.COM '));
      const unnormalized = await ensure({ ...guest('x@example.com'), email: ' WaNg@EXAMPLE.com ' });
      expect(again.id).toBe(first?.id);
      expect(unnormalized.id).toBe(first?.id);
      expect(await profileRows(database().db, 'wang@example.com')).toHaveLength(1);
    });

    it('lets parallel first bookings for one email all succeed with one profile', async () => {
      const count = 12;
      const db = createHotelDb({ url: database().url, poolMax: count });
      try {
        let arrived = 0;
        const gate = deferred();
        const results = await Promise.all(
          Array.from({ length: count }, (_, i) =>
            runTransaction(db, async (tx) => {
              await tx.orm.public.GuestProfile.where({ email: 'nobody@example.com' }).first();
              if (++arrived === count) gate.resolve();
              await gate.promise;
              const who = guest(i % 2 === 0 ? 'Parallel@Example.com' : 'parallel@example.COM');
              const profile = await ensureProfileForBooking(tx, who);
              await insertPendingBooking(tx, 100 + i, profile.id, who);
              return profile.id;
            }),
          ),
        );
        const profileId = present(results[0]);
        expect(new Set(results)).toEqual(new Set([profileId]));
        const rows = await profileRows(db, 'parallel@example.com');
        expect(rows.map((row) => row.id)).toEqual([profileId]);
        const bookings = await db.orm.public.Booking.where({ guestProfileId: profileId }).all();
        expect(bookings).toHaveLength(count);
      } finally {
        await db.close();
      }
    });

    it('waits for a first booking still in flight, then shares its profile', async () => {
      const { db, url } = database();
      const held = deferred();
      const created = deferred();
      let firstId = '';
      const first = runTransaction(db, async (tx) => {
        firstId = (await ensureProfileForBooking(tx, guest('inflight@example.com'))).id;
        created.resolve();
        await held.promise;
      });
      await created.promise;
      let secondDone = false;
      const second = ensure(guest('INFLIGHT@example.com')).then((profile) => {
        secondDone = true;
        return profile;
      });
      await waitForLockWaiters(url, 1);
      expect(secondDone).toBe(false);
      held.resolve();
      await first;
      expect((await second).id).toBe(firstId);
      expect(await profileRows(db, 'inflight@example.com')).toHaveLength(1);
    });
  });

  describe('refreshProfileFromBooking', () => {
    it('leaves an existing profile as it is; only the confirm step refreshes it', async () => {
      const t = (hours: number) => new Date(Date.UTC(2028, 1, 25, hours));
      const original = guest('refresh@example.com', { marketingEmailConsent: false });
      const created = await ensure(original);
      const afterFirst = await refresh({
        profileId: created.id,
        bookingId: fixtureId('booking', 201),
        guest: original,
        now: t(1),
      });
      expect(afterFirst).toMatchObject({
        termsAcceptedAt: t(1),
        marketingEmailConsent: false,
        marketingEmailConsentAt: null,
        detailsBookingId: fixtureId('booking', 201),
      });

      const other = guest('REFRESH@example.com', {
        givenName: 'Ming',
        familyName: 'Wong',
        givenNameLatin: null,
        familyNameLatin: null,
        phone: '+886 912 345 678',
        locale: 'zh-TW',
        marketingEmailConsent: true,
      });
      expect(await ensure(other)).toEqual(afterFirst);
      expect(await getProfile(deps(), created.id)).toEqual(afterFirst);

      const afterSecond = await refresh({
        profileId: created.id,
        bookingId: fixtureId('booking', 202),
        guest: other,
        now: t(2),
      });
      expect(afterSecond).toMatchObject({
        id: created.id,
        email: 'refresh@example.com',
        givenName: 'Ming',
        familyName: 'Wong',
        nameScript: 'latin',
        givenNameLatin: 'Ming',
        familyNameLatin: 'Wong',
        phoneE164: '+886912345678',
        phoneCountry: 'TW',
        preferredLocale: 'zh-TW',
        termsAcceptedAt: t(2),
        marketingEmailConsent: true,
        marketingEmailConsentAt: t(2),
        detailsBookingId: fixtureId('booking', 202),
      });

      const stillConsenting = await refresh({
        profileId: created.id,
        bookingId: fixtureId('booking', 203),
        guest: { ...other, marketingEmailConsent: true },
        now: t(3),
      });
      expect(stillConsenting).toMatchObject({
        termsAcceptedAt: t(3),
        marketingEmailConsentAt: t(2),
        detailsBookingId: fixtureId('booking', 203),
      });

      const withdrawn = await refresh({
        profileId: created.id,
        bookingId: fixtureId('booking', 204),
        guest: original,
        now: t(4),
      });
      expect(withdrawn).toMatchObject({
        givenName: '小明',
        marketingEmailConsent: false,
        marketingEmailConsentAt: t(4),
      });
    });

    it('never writes to an erased profile, and needs an existing one', async () => {
      const { db } = database();
      const who = guest('erased-refresh@example.com');
      const fixtureBooking = await book(
        db,
        210,
        who,
        { checkIn: d('2028-03-01'), checkOut: d('2028-03-02') },
        clock.now(),
      );
      expect(await eraseProfile(deps(), fixtureBooking.guestProfileId)).toBe('anonymized');
      const erased = await getProfile(deps(), fixtureBooking.guestProfileId);
      const after = await refresh({
        profileId: erased.id,
        bookingId: fixtureBooking.bookingId,
        guest: who,
        now: clock.now(),
      });
      expect(after).toEqual(erased);
      expect(await getProfile(deps(), erased.id)).toEqual(erased);
      await expect(
        refresh({
          profileId: fixtureId('profile', 999),
          bookingId: '',
          guest: who,
          now: new Date(),
        }),
      ).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
    });
  });

  describe('reads', () => {
    it('gets a profile by id and finds one by normalized email', async () => {
      const created = await ensure(guest('reader@example.com'));
      expect((await getProfile(deps(), created.id)).email).toBe('reader@example.com');
      expect((await findProfileByEmail(deps(), ' ＲＥＡＤＥＲ@Example.com '))?.id).toBe(created.id);
      expect(await findProfileByEmail(deps(), 'nobody-here@example.com')).toBeNull();
      expect(await findProfileByEmail(deps(), '   ')).toBeNull();
      for (const id of [fixtureId('profile', 404), 'not-a-uuid', '']) {
        await expect(getProfile(deps(), id)).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
      }
    });

    it('derives stay history from the bookings that were ever confirmed, latest first', async () => {
      const { db } = database();
      const who = guest('history@example.com');
      const at = clock.now();
      const march = await book(
        db,
        301,
        who,
        { checkIn: d('2028-03-05'), checkOut: d('2028-03-08') },
        at,
      );
      const leap = await book(
        db,
        302,
        who,
        { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
        at,
      );
      const pending = await book(
        db,
        303,
        who,
        { checkIn: d('2028-04-01'), checkOut: d('2028-04-02') },
        at,
      );
      const unpaid = await book(
        db,
        304,
        who,
        { checkIn: d('2028-04-03'), checkOut: d('2028-04-04') },
        at,
      );
      const cancelled = await book(
        db,
        305,
        who,
        { checkIn: d('2028-04-05'), checkOut: d('2028-04-06') },
        at,
      );
      const sameDay = await book(
        db,
        307,
        who,
        { checkIn: d('2028-03-05'), checkOut: d('2028-03-06') },
        at,
      );
      await book(
        db,
        306,
        guest('someone-else@example.com'),
        { checkIn: d('2028-04-07'), checkOut: d('2028-04-08') },
        at,
      );
      const bookings = db.orm.public.Booking;
      await bookings
        .where({ id: pending.bookingId })
        .updateFirst({ status: 'pending', confirmedAt: null });
      const cancel = {
        status: 'cancelled' as const,
        cancelledAt: at,
        cancelledBy: 'system' as const,
      };
      await bookings
        .where({ id: unpaid.bookingId })
        .updateFirst({ ...cancel, confirmedAt: null, cancellationCode: 'hold_expired' });
      await bookings
        .where({ id: cancelled.bookingId })
        .updateFirst({ ...cancel, cancelledBy: 'admin', cancellationCode: 'staff_cancelled' });

      const history = await getStayHistory(deps(), march.guestProfileId);
      expect(history).toEqual([
        {
          bookingId: cancelled.bookingId,
          reference: 'PROFILE305',
          propertyId: fixture.property.id,
          checkIn: '2028-04-05',
          checkOut: '2028-04-06',
          nights: 1,
          status: 'cancelled',
          totalYen: 33_000,
        },
        expect.objectContaining({ bookingId: sameDay.bookingId, nights: 1 }),
        expect.objectContaining({
          bookingId: march.bookingId,
          nights: 3,
          status: 'confirmed',
          totalYen: 99_000,
        }),
        expect.objectContaining({
          bookingId: leap.bookingId,
          checkIn: '2028-02-28',
          checkOut: '2028-03-01',
          nights: 2,
        }),
      ]);
      await expect(getStayHistory(deps(), fixtureId('profile', 404))).rejects.toMatchObject({
        code: 'PROFILE_NOT_FOUND',
      });
    });
  });

  describe('updates', () => {
    it('updates names, phone and locale after checking them', async () => {
      const created = await ensure(guest('update@example.com'));
      clock.advance({ minutes: 1 });
      const updated = await updateProfile(deps(), created.id, {
        givenName: '美玲',
        givenNameLatin: 'Meiling',
        phoneE164: '0912-345-678',
        phoneCountry: 'TW',
        preferredLocale: 'zh-TW',
      });
      expect(updated).toMatchObject({
        givenName: '美玲',
        familyName: '王',
        nameScript: 'han',
        givenNameLatin: 'Meiling',
        familyNameLatin: 'Wang',
        phoneE164: '+886912345678',
        phoneCountry: 'TW',
        preferredLocale: 'zh-TW',
        email: 'update@example.com',
      });
      expect(await getProfile(deps(), created.id)).toEqual(updated);
      expect(await updateProfile(deps(), created.id, {})).toEqual(updated);

      const refused = await updateProfile(deps(), created.id, {
        familyName: '李',
        familyNameLatin: '',
        phoneE164: 'garbage',
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(HotelError);
      expect((refused as HotelError).details.issues).toEqual([
        { path: 'familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
        { path: 'phoneE164', code: 'PHONE_INVALID' },
      ]);
      expect(await getProfile(deps(), created.id)).toEqual(updated);
    });

    it('moves the consent timestamp only when the consent changes', async () => {
      const created = await ensure(guest('consent@example.com'));
      expect(created.marketingEmailConsentAt).toBeNull();
      const unchanged = await updateMarketingConsent(deps(), created.id, false);
      expect(unchanged).toEqual(created);
      clock.advance({ hours: 1 });
      const given = await updateMarketingConsent(deps(), created.id, true);
      expect(given).toMatchObject({
        marketingEmailConsent: true,
        marketingEmailConsentAt: clock.now(),
      });
      const givenAt = clock.now();
      clock.advance({ hours: 1 });
      expect(await updateMarketingConsent(deps(), created.id, true)).toMatchObject({
        marketingEmailConsentAt: givenAt,
      });
      clock.advance({ hours: 1 });
      expect(await updateMarketingConsent(deps(), created.id, false)).toMatchObject({
        marketingEmailConsent: false,
        marketingEmailConsentAt: clock.now(),
      });
    });

    it('refuses to update an erased or unknown profile', async () => {
      const { db } = database();
      const who = guest('erased-update@example.com', { marketingEmailConsent: true });
      const booked = await book(
        db,
        401,
        who,
        { checkIn: d('2028-03-10'), checkOut: d('2028-03-11') },
        clock.now(),
      );
      await eraseProfile(deps(), booked.guestProfileId);
      const erased = await getProfile(deps(), booked.guestProfileId);
      await expect(updateProfile(deps(), erased.id, { givenName: 'Taro' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      await expect(updateMarketingConsent(deps(), erased.id, true)).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect(await getProfile(deps(), erased.id)).toEqual(erased);
      for (const id of [fixtureId('profile', 405), 'nope']) {
        await expect(updateProfile(deps(), id, {})).rejects.toMatchObject({
          code: 'PROFILE_NOT_FOUND',
        });
        await expect(updateMarketingConsent(deps(), id, true)).rejects.toMatchObject({
          code: 'PROFILE_NOT_FOUND',
        });
      }
    });
  });
});
