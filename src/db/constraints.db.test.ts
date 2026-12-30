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

const d = (value: string) => value as IsoDate;

describeDb('database constraints', (database) => {
  const fixture = buildPropertyFixture({ n: 1 });
  const [doubleKing, twin] = fixture.roomTypes;

  it('loads a fixture whose top tier is Double King', async () => {
    const { db } = database();
    await insertPropertyFixture(db, fixture);
    const tiers = await db.orm.public.RoomTier.where({ propertyId: fixture.property.id })
      .orderBy((t) => t.rank.asc())
      .all();
    expect(tiers.map((t) => [t.rank, t.kind])).toEqual([
      [0, 'double_king'],
      [1, 'standard'],
    ]);
  });

  it('refuses a Double King tier below the top and a second top tier', async () => {
    const { db } = database();
    const propertyId = fixture.property.id;
    await expect(
      db.orm.public.RoomTier.create({
        id: fixtureId('tier', 9001),
        propertyId,
        kind: 'double_king',
        rank: 2,
        code: 'second_dk',
        name: sameText('Second'),
      }),
    ).rejects.toThrow();
    await expect(
      db.orm.public.RoomTier.create({
        id: fixtureId('tier', 9002),
        propertyId,
        kind: 'standard',
        rank: 0,
        code: 'usurper',
        name: sameText('Usurper'),
      }),
    ).rejects.toThrow();
  });

  it('refuses a Double King room without two king beds', async () => {
    const { db } = database();
    await expect(
      db.orm.public.RoomType.create({
        id: fixtureId('roomType', 9001),
        propertyId: fixture.property.id,
        tierId: fixture.tiers[0]?.id ?? '',
        tierKind: 'double_king',
        code: 'one_king',
        name: sameText('One king'),
        description: sameText('One king'),
        maxGuests: 2,
        sizeSqm: 30,
        kingBeds: 1,
      }),
    ).rejects.toThrow();
  });

  it('makes allocating past the total impossible', async () => {
    const { db } = database();
    if (!twin || !doubleKing) throw new Error('fixture shape');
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
        quotedTotalYen: 1000,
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
      roomSubtotalYen: 1000,
      feesYen: 0,
      taxYen: 0,
      totalYen: 1000,
      priceBreakdown: {},
      policyText: 'x',
      policyLocale: 'ja',
      policySnapshot: {},
      paymentMethod: 'card',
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
        method: 'alipay',
        status: 'requires_action',
        amountYen: 1000,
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
        method: 'kakao_pay',
        status: 'failed',
        amountYen: 1000,
        idempotencyKey: `constraint:${booking.id}:return:${n}`,
        requestedAt: now,
        ...values,
      });
    await expect(attempt(10, { status: 'timed_out', retryable: true })).rejects.toThrow();
    await expect(attempt(11, { retryable: true })).resolves.toMatchObject({ retryable: true });
    await expect(
      attempt(12, { operation: 'refund', providerReturn: { pg_token: 't' } }),
    ).rejects.toThrow();
    await expect(attempt(13, { providerReturn: ['t'] })).rejects.toThrow();
    await expect(attempt(14, { providerReturn: { pg_token: 't' } })).resolves.toBeDefined();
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
