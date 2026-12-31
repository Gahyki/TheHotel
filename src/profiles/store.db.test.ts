import { beforeAll, describe, expect, it } from 'vitest';
import { HotelError } from '../core/errors.ts';
import { type HotelSettings, resolveSettings } from '../core/settings.ts';
import { createHotelDb, type HotelDb } from '../db/client.ts';
import { runTransaction } from '../db/tx.ts';
import { createTestClock } from '../testing/clock.ts';
import { insertInventory, insertPropertyFixture } from '../testing/fixtures.ts';
import { fixtureId } from '../testing/ids.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { describeDb } from '../testing/vitest.ts';
import {
  d,
  deferred,
  guest,
  present,
  profileProperty,
  waitForLockWaiters,
} from './db-test-helpers.ts';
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
import type { ValidGuest } from './types.ts';

const { fixture, roomTypeId, book, insertPendingBooking } = profileProperty(31, 'PROFILE');

async function profileRows(db: HotelDb, email: string) {
  return db.orm.public.GuestProfile.where({ email }).all();
}

describeDb('guest profiles', (database) => {
  const clock = createTestClock();
  const deps = () => ({ db: database().db, clock, settings: resolveSettings(TEST_SETTINGS) });
  const ensure = (who: ValidGuest) =>
    runTransaction(database().db, (tx) => ensureProfileForBooking(tx, who));
  const refresh = (input: Parameters<typeof refreshProfileFromBooking>[1]) =>
    runTransaction(database().db, (tx) => refreshProfileFromBooking(tx, input));

  beforeAll(async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId,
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
        nameScript: 'Hani',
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
        nameScript: 'Latn',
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
      const fixtureBooking = await book(db, 210, who, clock.now(), {
        checkIn: d('2028-03-01'),
        checkOut: d('2028-03-02'),
      });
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
      const march = await book(db, 301, who, at, {
        checkIn: d('2028-03-05'),
        checkOut: d('2028-03-08'),
      });
      const leap = await book(db, 302, who, at, {
        checkIn: d('2028-02-28'),
        checkOut: d('2028-03-01'),
      });
      const pending = await book(db, 303, who, at, {
        checkIn: d('2028-04-01'),
        checkOut: d('2028-04-02'),
      });
      const unpaid = await book(db, 304, who, at, {
        checkIn: d('2028-04-03'),
        checkOut: d('2028-04-04'),
      });
      const cancelled = await book(db, 305, who, at, {
        checkIn: d('2028-04-05'),
        checkOut: d('2028-04-06'),
      });
      const sameDay = await book(db, 307, who, at, {
        checkIn: d('2028-03-05'),
        checkOut: d('2028-03-06'),
      });
      await book(db, 306, guest('someone-else@example.com'), at, {
        checkIn: d('2028-04-07'),
        checkOut: d('2028-04-08'),
      });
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
          currency: 'USD',
          total: 33_000,
        },
        expect.objectContaining({ bookingId: sameDay.bookingId, nights: 1 }),
        expect.objectContaining({
          bookingId: march.bookingId,
          nights: 3,
          status: 'confirmed',
          total: 99_000,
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
        nameScript: 'Hani',
        givenNameLatin: 'Meiling',
        familyNameLatin: 'Wang',
        phoneE164: '+886912345678',
        phoneCountry: 'TW',
        preferredLocale: 'zh-TW',
        email: 'update@example.com',
      });
      expect(await getProfile(deps(), created.id)).toEqual(updated);
      expect(await updateProfile(deps(), created.id, {})).toEqual(updated);

      const patch = { familyName: '李', phoneE164: 'garbage' };
      const issues = async (settings: Partial<HotelSettings>) => {
        const refused = await updateProfile(
          { ...deps(), settings: resolveSettings({ ...TEST_SETTINGS, ...settings }) },
          created.id,
          patch,
        ).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(HotelError);
        return (refused as HotelError).details.issues;
      };
      // The site's name rules decide whether the new family name needs a Latin form.
      expect(await issues({})).toEqual([{ path: 'phoneE164', code: 'PHONE_INVALID' }]);
      expect(
        await issues({ guestNames: { latinForm: 'required', familyName: 'required' } }),
      ).toEqual([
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
      const booked = await book(db, 401, who, clock.now(), {
        checkIn: d('2028-03-10'),
        checkOut: d('2028-03-11'),
      });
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
