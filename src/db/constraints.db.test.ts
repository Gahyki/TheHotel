import { expect, it } from 'vitest';
import type { IsoDate } from '../core/types.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  sameText,
} from '../testing/fixtures.ts';
import { fixtureId } from '../testing/ids.ts';
import { describeDb } from '../testing/vitest.ts';
import type { JsonValue } from './json.ts';

const d = (value: string) => value as IsoDate;

describeDb('database constraints', (database) => {
  const fixture = buildPropertyFixture({ n: 1 });
  const other = buildPropertyFixture({ n: 2 });
  const twin = fixture.roomTypes[1];
  const violation = (constraint: RegExp) =>
    expect.objectContaining({ constraint: expect.stringMatching(constraint) });

  it("loads a fixture with the property's own ladder", async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    await insertPropertyFixture(db, other);
    const tiers = await db.orm.public.RoomTier.where({ propertyId: fixture.property.id })
      .orderBy((t) => t.rank.asc())
      .all();
    expect(tiers.map((t) => [t.rank, t.kind, t.code])).toEqual([
      [0, 'suite', 'suite'],
      [1, 'standard', 'standard_twin'],
    ]);
  });

  it('keeps one tier per rank in a property, ranks from 0 and only the known classes', async () => {
    const { db } = database();
    const tier = (n: number, fields: { rank: number; kind?: string }) =>
      db.orm.public.RoomTier.create({
        id: fixtureId('tier', n),
        propertyId: fixture.property.id,
        code: `extra_${n}`,
        name: sameText('Extra'),
        ...fields,
        kind: (fields.kind ?? 'standard') as 'standard',
      });
    await expect(tier(9001, { rank: 0 })).rejects.toEqual(
      violation(/^RoomTier_propertyId_rank_key/),
    );
    await expect(tier(9002, { rank: -1 })).rejects.toEqual(violation(/^room_tier_rank_/));
    await expect(tier(9003, { rank: 2, kind: 'penthouse' })).rejects.toEqual(
      violation(/^RoomTier_kind_check_/),
    );
    await expect(tier(9004, { rank: 2, kind: 'deluxe' })).resolves.toBeDefined();
  });

  it("refuses a room type on another property's tier, and takes any beds in any tier", async () => {
    const { db } = database();
    const roomType = (n: number, tierId: string) =>
      db.orm.public.RoomType.create({
        id: fixtureId('roomType', n),
        propertyId: fixture.property.id,
        tierId,
        code: `extra_${n}`,
        name: sameText('Extra'),
        description: sameText('Extra'),
        maxGuests: 2,
        sizeSqm: 30,
        kingBeds: 1,
      });
    await expect(roomType(9001, other.tiers[0]?.id ?? '')).rejects.toEqual(
      violation(/^RoomType_tierId_propertyId_fkey/),
    );
    await expect(roomType(9002, fixture.tiers[0]?.id ?? '')).resolves.toBeDefined();
  });

  it('makes allocating past the total impossible', async () => {
    const { db } = database();
    if (!twin) throw new Error('fixture shape');
    await insertInventory(db, {
      roomTypeId: twin.id,
      from: d('2028-02-28'),
      to: d('2028-03-01'),
      total: 1,
    });
    const day = await db.orm.public.InventoryDay.where({
      roomTypeId: twin.id,
      date: '2028-02-29',
    }).first();
    if (!day) throw new Error('missing inventory day');
    await db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ allocated: 1 });
    await expect(
      db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ allocated: 2 }),
    ).rejects.toThrow();
    await expect(
      db.orm.public.InventoryDay.where({ id: day.id }).updateFirst({ total: 0 }),
    ).rejects.toThrow();
  });
});

describeDb('ownership and privacy constraints', (database) => {
  const fixture = buildPropertyFixture({ n: 5 });
  const roomType = fixture.roomTypes[0];
  const ratePlan = fixture.ratePlans[0];
  const now = new Date('2028-02-25T01:00:00.000Z');
  const hash = 'a'.repeat(64);

  async function seed() {
    const { db } = database();
    if (!roomType || !ratePlan) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: roomType.id,
      from: d('2028-02-28'),
      to: d('2028-03-01'),
      total: 2,
    });
    const day = await db.orm.public.InventoryDay.where({
      roomTypeId: roomType.id,
      date: '2028-02-28',
    }).first();
    const hold = (status: 'active' | 'converted', clientKey: string | null = null) =>
      db.orm.public.Hold.create({
        propertyId: fixture.property.id,
        roomTypeId: roomType.id,
        ratePlanId: ratePlan.id,
        checkIn: '2028-02-28',
        checkOut: '2028-03-01',
        rooms: 1,
        adults: 1,
        children: 0,
        quotedTotal: 1000,
        quotedCurrency: 'USD',
        policySnapshot: {},
        clientKey,
        status,
        expiresAt: now,
      });
    const profile = await db.orm.public.GuestProfile.create({
      email: 'owner@example.com',
      preferredLocale: 'ja',
    });
    const converted = await hold('converted');
    const booking = await db.orm.public.Booking.create({
      reference: 'CONSTRAINT1',
      propertyId: fixture.property.id,
      roomTypeId: roomType.id,
      ratePlanId: ratePlan.id,
      holdId: converted.id,
      guestProfileId: profile.id,
      status: 'confirmed',
      checkIn: '2028-02-28',
      checkOut: '2028-03-01',
      checkInAt: now,
      nights: 2,
      rooms: 1,
      adults: 1,
      children: 0,
      locale: 'ja',
      guestEmail: 'owner@example.com',
      currency: 'USD',
      taxIncluded: false,
      roomSubtotal: 1000,
      feeTotal: 0,
      taxAmount: 0,
      total: 1000,
      priceBreakdown: {},
      policyText: 'x',
      policyLocale: 'ja',
      policySnapshot: {},
      paymentMethod: 'card',
      paymentDeadline: now,
      paymentDescription: 'CONSTRAINT1',
      confirmedAt: now,
    });
    if (!day) throw new Error('missing inventory day');
    return { db, day, hold, converted, booking };
  }

  let rows: Awaited<ReturnType<typeof seed>>;

  it('gives every night allocation exactly one owner', async () => {
    rows = await seed();
    const { db, day, hold, converted, booking } = rows;
    const active = await hold('active');
    const allocation = (holdId: string, bookingId: string | null, expiresAt: Date | null) =>
      db.orm.public.NightAllocation.create({
        inventoryDayId: day.id,
        holdId,
        bookingId,
        date: '2028-02-28',
        rooms: 1,
        expiresAt,
      });
    await expect(allocation(converted.id, booking.id, now)).rejects.toThrow();
    await expect(allocation(active.id, null, null)).rejects.toThrow();
    await expect(allocation(converted.id, booking.id, null)).resolves.toBeDefined();
    await expect(allocation(active.id, null, now)).resolves.toBeDefined();
  });

  it("keeps a hold's quote currency and policy, and a booking's payment description", async () => {
    const { db, converted, booking } = rows;
    const hold = db.orm.public.Hold.where({ id: converted.id });
    await expect(hold.updateFirst({ quotedCurrency: null as never })).rejects.toThrow();
    await expect(hold.updateFirst({ quotedCurrency: 'usd' })).rejects.toThrow();
    await expect(hold.updateFirst({ policySnapshot: null as never })).rejects.toThrow();
    await expect(
      db.orm.public.Booking.where({ id: booking.id }).updateFirst({
        paymentDescription: null as never,
      }),
    ).rejects.toThrow();
    await expect(hold.updateFirst({ quotedCurrency: 'USD' })).resolves.toBeDefined();
  });

  it('keeps a hold client key only as a 64-hex key on an active hold', async () => {
    const { hold } = rows;
    await expect(hold('active', '203.0.113.7')).rejects.toThrow();
    await expect(hold('converted', hash)).rejects.toThrow();
    await expect(hold('active', hash)).resolves.toBeDefined();
  });

  it('refuses an erased profile that keeps a romanized name, phone country or consent', async () => {
    const { db } = rows;
    const erased = { email: null, preferredLocale: 'ja' as const, anonymizedAt: now };
    for (const extra of [
      { givenNameLatin: 'Taro' },
      { familyNameLatin: 'Yamada' },
      { phoneCountry: 'JP' },
      { marketingEmailConsent: true },
    ]) {
      await expect(db.orm.public.GuestProfile.create({ ...erased, ...extra })).rejects.toThrow();
    }
    await expect(db.orm.public.GuestProfile.create(erased)).resolves.toBeDefined();
  });

  it('refuses an anonymized booking that keeps guest details, special requests or consent', async () => {
    const { db, booking } = rows;
    const target = db.orm.public.Booking.where({ id: booking.id });
    await expect(target.updateFirst({ anonymizedAt: now })).rejects.toThrow();
    await expect(
      target.updateFirst({ anonymizedAt: now, guestEmail: null, specialRequests: 'late' }),
    ).rejects.toThrow();
    await expect(
      target.updateFirst({ anonymizedAt: now, guestEmail: null, marketingEmailConsent: true }),
    ).rejects.toThrow();
    await expect(
      target.updateFirst({ anonymizedAt: now, guestEmail: null }),
    ).resolves.toBeDefined();
  });

  it('needs a recipient for a deliverable message and empties a redacted one', async () => {
    const { db, booking } = rows;
    const message = (n: number, values: Record<string, unknown>) =>
      db.orm.public.OutboundMessage.create({
        kind: 'booking_confirmation',
        status: 'pending',
        dedupeKey: `constraint:${n}`,
        locale: 'ja',
        toEmail: 'owner@example.com',
        bookingId: booking.id,
        payload: { guestName: 'Taro' },
        availableAt: now,
        ...values,
      });
    await expect(message(1, { toEmail: null })).rejects.toThrow();
    await expect(message(2, { status: 'sending', toEmail: null })).rejects.toThrow();
    await expect(
      message(3, { status: 'cancelled', toEmail: null, redactedAt: now }),
    ).rejects.toThrow();
    await expect(
      message(4, { status: 'cancelled', toEmail: null, payload: {}, redactedAt: now }),
    ).resolves.toBeDefined();
  });

  it('stores the action of an attempt that waits for the guest', async () => {
    const { db, booking } = rows;
    const attempt = (n: number, action: { type: 'qr'; data: string } | null) =>
      db.orm.public.PaymentAttempt.create({
        bookingId: booking.id,
        operation: 'authorize',
        attemptNo: n,
        method: 'qr_wallet',
        status: 'requires_action',
        amount: 1000,
        currency: 'USD',
        idempotencyKey: `constraint:${booking.id}:${n}`,
        action,
        requestedAt: now,
      });
    await expect(attempt(1, null)).rejects.toThrow();
    await expect(
      attempt(2, { type: 'qr', data: 'https://pay.example.test/qr' }),
    ).resolves.toBeDefined();
  });

  it('marks only failed attempts retryable and keeps provider returns on authorizations', async () => {
    const { db, booking } = rows;
    const attempt = (n: number, values: Record<string, unknown>) =>
      db.orm.public.PaymentAttempt.create({
        bookingId: booking.id,
        operation: 'authorize',
        attemptNo: n,
        method: 'redirect_wallet',
        status: 'failed',
        amount: 1000,
        currency: 'USD',
        idempotencyKey: `constraint:${booking.id}:return:${n}`,
        requestedAt: now,
        ...values,
      });
    await expect(attempt(10, { status: 'timed_out', retryable: true })).rejects.toThrow();
    await expect(attempt(11, { retryable: true })).resolves.toMatchObject({ retryable: true });
    await expect(
      attempt(12, { operation: 'refund', providerReturn: { return_token: 't' } }),
    ).rejects.toThrow();
    await expect(attempt(13, { providerReturn: ['t'] })).rejects.toThrow();
    await expect(attempt(14, { providerReturn: { return_token: 't' } })).resolves.toBeDefined();
  });

  it('gives every cancelled booking a cancellation code', async () => {
    const { db, booking } = rows;
    const target = db.orm.public.Booking.where({ id: booking.id });
    const cancelled = {
      status: 'cancelled' as const,
      cancelledAt: now,
      cancelledBy: 'admin' as const,
    };
    await expect(target.updateFirst(cancelled)).rejects.toThrow();
    await expect(
      target.updateFirst({ ...cancelled, cancellationCode: 'staff_cancelled' }),
    ).resolves.toMatchObject({ cancellationCode: 'staff_cancelled' });
    await expect(
      target.updateFirst({ status: 'confirmed', cancelledAt: null, cancelledBy: null }),
    ).rejects.toThrow();
  });
});

describeDb('zone, currency, tax and text constraints', (database) => {
  const fixture = buildPropertyFixture({ n: 7 });
  const violation = (constraint: RegExp) =>
    expect.objectContaining({ constraint: expect.stringMatching(constraint) });

  it("takes any IANA-shaped zone and ISO codes, and refuses others and Japan's old pins", async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    const property = db.orm.public.Property.where({ id: fixture.property.id });
    for (const [values, constraint] of [
      [{ timezone: '+09:00' }, /^property_timezone_/],
      [{ timezone: 'Asia/Tokyo; DROP' }, /^property_timezone_/],
      [{ currency: 'usd' }, /^property_currency_/],
      [{ countryCode: 'USA' }, /^property_country_/],
      [{ addressLine1: '' }, /^property_address_/],
      [{ taxBasisPoints: 10_001 }, /^property_tax_rate_/],
      [{ latitude: 91 }, /^property_location_/],
    ] as const) {
      await expect(property.updateFirst(values)).rejects.toEqual(violation(constraint));
    }
    for (const values of [
      { timezone: 'America/Argentina/Buenos_Aires', currency: 'KWD', countryCode: 'KW' },
      { timezone: 'Australia/Lord_Howe', currency: 'AUD', countryCode: 'AU' },
      { timezone: 'Etc/GMT+5', postalCode: null, administrativeArea: null, locality: null },
      { latitude: -45.5, longitude: -170.25, taxBasisPoints: 0 },
    ]) {
      await expect(property.updateFirst(values)).resolves.toMatchObject(values);
    }
  });

  it('keeps LocalizedText an object of strings keyed by locale tag', async () => {
    const { db } = database();
    const property = db.orm.public.Property.where({ id: fixture.property.id });
    const bad: JsonValue[] = [{}, [], 'Example', { en: 5 }, { 'not a tag': 'x' }, { en_US: 'x' }];
    for (const name of bad) {
      await expect(property.updateFirst({ name })).rejects.toEqual(
        violation(/^property_name_text_/),
      );
    }
    await expect(property.updateFirst({ addressForms: {} })).rejects.toEqual(
      violation(/^property_address_forms_text_/),
    );
    const name = { 'zh-Hant-TW': '示例', 'de-CH': 'Beispiel', fil: 'Halimbawa' };
    await expect(property.updateFirst({ name, addressForms: null })).resolves.toMatchObject({
      name,
      addressForms: null,
    });
  });
});
