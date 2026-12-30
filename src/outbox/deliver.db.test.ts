import { beforeEach, expect, it } from 'vitest';
import { createHotelDeps } from '../core/deps.ts';
import { HotelError } from '../core/errors.ts';
import type { IsoDate, PolicySnapshot } from '../core/types.ts';
import { localToInstant } from '../dates/calendar.ts';
import type { HotelDb } from '../db/client.ts';
import { toJsonColumn } from '../db/json.ts';
import type { PriceQuote } from '../pricing/types.ts';
import { insertBookingFixture } from '../testing/bookings.ts';
import { createTestClock, FIXED_NOW, type TestClock } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  FIXTURE_CURRENCY,
  FIXTURE_TIME_ZONE,
  insertInventory,
  insertPropertyFixture,
} from '../testing/fixtures.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { describeDb } from '../testing/vitest.ts';
import { deliverPendingMessages, STALE_CLAIM_MINUTES } from './deliver.ts';
import type {
  BookingMessagePayload,
  DeliveryDeps,
  MailTransport,
  OutboundMessageView,
  OutgoingEmail,
} from './types.ts';

const d = (value: string) => value as IsoDate;
const MINUTE = 60_000;

function payload(bookingId: string, reference: string): BookingMessagePayload {
  return {
    version: 2,
    bookingId,
    reference,
    status: 'confirmed',
    locale: 'ja',
    guestName: '山田 花子',
    propertyName: '見本ベイハウス',
    propertyAddress: '見本県見本町1-2-3',
    roomTypeName: 'ツイン',
    checkIn: d('2028-02-28'),
    checkOut: d('2028-03-01'),
    checkInTime: '15:00',
    checkOutTime: '11:00',
    timezone: 'Asia/Tokyo',
    nights: 2,
    rooms: 1,
    adults: 2,
    children: 0,
    currency: 'JPY',
    lines: [],
    roomSubtotal: 60_000,
    feeTotal: 0,
    taxAmount: 6_000,
    taxIncluded: false,
    total: 66_000,
    policyText: 'チェックイン48時間前までキャンセル無料',
    cancellationFee: null,
    refundAmount: null,
  };
}

let sequence = 0;

async function message(
  db: HotelDb,
  options: {
    bookingId?: string | null;
    status?: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';
    availableAt?: Date;
    claimedAt?: Date | null;
    attempts?: number;
    toEmail?: string;
    lastError?: string | null;
  } = {},
) {
  sequence += 1;
  const bookingId = options.bookingId ?? null;
  return db.orm.public.OutboundMessage.create({
    kind: 'booking_confirmation',
    status: options.status ?? 'pending',
    dedupeKey: `test:${sequence}`,
    locale: 'ja',
    toEmail: options.toEmail ?? `guest${sequence}@example.com`,
    bookingId,
    payload: toJsonColumn(payload(bookingId ?? '', `REF${sequence}`)),
    attempts: options.attempts ?? 0,
    availableAt: options.availableAt ?? new Date(FIXED_NOW),
    claimedAt: options.claimedAt ?? null,
    lastError: options.lastError ?? null,
  });
}

function recorder(fail: (email: OutgoingEmail) => boolean = () => false) {
  const sent: OutgoingEmail[] = [];
  const transport: MailTransport = {
    async send(email) {
      if (fail(email)) throw new Error(`SMTP 550 mailbox ${email.to} unavailable`);
      sent.push(email);
    },
  };
  return { sent, transport };
}

const render = (view: OutboundMessageView): OutgoingEmail => ({
  to: view.toEmail,
  subject: `${view.payload.reference} ${view.id}`,
  text: view.payload.policyText,
});

function delivery(
  db: HotelDb,
  clock: TestClock,
  transport: MailTransport,
  renderer = render,
): DeliveryDeps {
  return {
    ...createHotelDeps({ db, clock, settings: TEST_SETTINGS }),
    transport,
    render: renderer,
  };
}

describeDb('deliverPendingMessages', (database) => {
  let clock: TestClock;

  beforeEach(async () => {
    await database().truncate();
    clock = createTestClock(FIXED_NOW);
  });

  it('renders, sends and marks each due message sent', async () => {
    const { db } = database();
    const due = await message(db);
    const later = await message(db, { availableAt: new Date(Date.parse(FIXED_NOW) + MINUTE) });
    const views: OutboundMessageView[] = [];
    const { sent, transport } = recorder();
    const result = await deliverPendingMessages(
      delivery(db, clock, transport, (view) => {
        views.push(view);
        return render(view);
      }),
    );
    expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(sent.map((email) => email.to)).toEqual([due.toEmail]);
    expect(views[0]).toMatchObject({
      id: due.id,
      status: 'sending',
      attempts: 1,
      toEmail: due.toEmail,
      locale: 'ja',
      kind: 'booking_confirmation',
    });
    expect(views[0]?.payload).toEqual(due.payload);
    const row = await db.orm.public.OutboundMessage.where({ id: due.id }).first();
    expect(row).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    expect(row?.sentAt).toEqual(new Date(FIXED_NOW));
    expect((await db.orm.public.OutboundMessage.where({ id: later.id }).first())?.status).toBe(
      'pending',
    );
  });

  it('never claims sent, failed or cancelled messages', async () => {
    const { db } = database();
    for (const status of ['sent', 'failed', 'cancelled'] as const) await message(db, { status });
    const { sent, transport } = recorder();
    expect(await deliverPendingMessages(delivery(db, clock, transport))).toEqual({
      sent: 0,
      retried: 0,
      failed: 0,
    });
    expect(sent).toEqual([]);
  });

  it('retries with growing backoff until maxAttempts, then fails, and keeps email addresses out of the error', async () => {
    const { db } = database();
    const row = await message(db, { toEmail: 'yamada.hanako@example.com' });
    const { sent, transport } = recorder(() => true);
    const deps = delivery(db, clock, transport);
    const state = async () => db.orm.public.OutboundMessage.where({ id: row.id }).first();

    expect(await deliverPendingMessages(deps, { maxAttempts: 3, retryDelayMinutes: 10 })).toEqual({
      sent: 0,
      retried: 1,
      failed: 0,
    });
    let current = await state();
    expect(current).toMatchObject({ status: 'pending', attempts: 1, claimedAt: null });
    expect(current?.availableAt).toEqual(new Date(Date.parse(FIXED_NOW) + 10 * MINUTE));
    expect(current?.lastError).toBe('Error: SMTP 550 mailbox [email] unavailable');

    clock.advance({ minutes: 9 });
    expect(await deliverPendingMessages(deps, { maxAttempts: 3, retryDelayMinutes: 10 })).toEqual({
      sent: 0,
      retried: 0,
      failed: 0,
    });
    clock.advance({ minutes: 1 });
    expect(await deliverPendingMessages(deps, { maxAttempts: 3, retryDelayMinutes: 10 })).toEqual({
      sent: 0,
      retried: 1,
      failed: 0,
    });
    current = await state();
    expect(current?.attempts).toBe(2);
    expect(current?.availableAt).toEqual(new Date(clock.now().getTime() + 20 * MINUTE));

    clock.advance({ minutes: 20 });
    expect(await deliverPendingMessages(deps, { maxAttempts: 3, retryDelayMinutes: 10 })).toEqual({
      sent: 0,
      retried: 0,
      failed: 1,
    });
    current = await state();
    expect(current).toMatchObject({ status: 'failed', attempts: 3 });
    clock.advance({ days: 2 });
    expect(await deliverPendingMessages(deps, { maxAttempts: 3 })).toEqual({
      sent: 0,
      retried: 0,
      failed: 0,
    });
    expect(sent).toEqual([]);
  });

  it('clears the last error when a retry is sent', async () => {
    const { db } = database();
    const row = await message(db, { attempts: 1, lastError: 'Error: SMTP 421 try again later' });
    const { transport } = recorder();
    expect(await deliverPendingMessages(delivery(db, clock, transport))).toEqual({
      sent: 1,
      retried: 0,
      failed: 0,
    });
    expect(await db.orm.public.OutboundMessage.where({ id: row.id }).first()).toMatchObject({
      status: 'sent',
      attempts: 2,
      lastError: null,
    });
  });

  it('caps the backoff at a day and treats a render error like a send error', async () => {
    const { db } = database();
    const row = await message(db, { attempts: 12 });
    const { transport } = recorder();
    const deps = delivery(db, clock, transport, () => {
      throw new TypeError('template missing');
    });
    expect(await deliverPendingMessages(deps, { maxAttempts: 20, retryDelayMinutes: 5 })).toEqual({
      sent: 0,
      retried: 1,
      failed: 0,
    });
    const current = await db.orm.public.OutboundMessage.where({ id: row.id }).first();
    expect(current?.availableAt).toEqual(new Date(Date.parse(FIXED_NOW) + 24 * 60 * MINUTE));
    expect(current?.lastError).toBe('TypeError: template missing');
  });

  it("delivers one booking's messages and honours the limit", async () => {
    const { db } = database();
    const fixture = buildPropertyFixture({ n: 701 });
    const [room] = fixture.roomTypes;
    const [plan] = fixture.ratePlans;
    if (!room || !plan) throw new Error('fixture shape');
    await insertPropertyFixture(db, fixture);
    await insertInventory(db, {
      roomTypeId: room.id,
      from: d('2028-02-28'),
      to: d('2028-03-01'),
      total: 2,
    });
    const quote: PriceQuote = {
      version: 2,
      currency: FIXTURE_CURRENCY,
      nights: 2,
      rooms: 1,
      lines: [],
      roomSubtotal: 60_000,
      feeTotal: 0,
      taxableAmount: 60_000,
      taxAmount: 6_000,
      total: 66_000,
      taxName: { en: 'Tax' },
      taxBasisPoints: 1000,
      taxIncluded: false,
      taxRounding: 'floor',
    };
    const snapshot: PolicySnapshot = {
      version: 1,
      refundable: true,
      policyCode: 'flex48',
      rules: fixture.policy.rules,
      timezone: FIXTURE_TIME_ZONE,
      checkIn: d('2028-02-28'),
      checkInTime: '15:00',
      checkInAt: localToInstant(d('2028-02-28'), '15:00', FIXTURE_TIME_ZONE).toISOString(),
    };
    const { bookingId } = await insertBookingFixture(db, {
      n: 7011,
      propertyId: fixture.property.id,
      roomTypeId: room.id,
      ratePlanId: plan.id,
      stay: { checkIn: d('2028-02-28'), checkOut: d('2028-03-01') },
      guest: {
        email: 'guest@example.com',
        givenName: 'A',
        familyName: 'B',
        givenNameLatin: 'A',
        familyNameLatin: 'B',
        phoneE164: '+819012345678',
        phoneCountry: 'JP',
        locale: 'ja',
      },
      quote,
      policy: { snapshot, text: 'policy' },
      reference: 'REF7011',
      confirmedAt: new Date(FIXED_NOW),
    });
    const mine = await message(db, { bookingId });
    await message(db);
    await message(db);
    const { sent, transport } = recorder();
    const deps = delivery(db, clock, transport);
    expect(await deliverPendingMessages(deps, { bookingId })).toEqual({
      sent: 1,
      retried: 0,
      failed: 0,
    });
    expect(sent.map((email) => email.to)).toEqual([mine.toEmail]);
    expect(await deliverPendingMessages(deps, { limit: 1 })).toEqual({
      sent: 1,
      retried: 0,
      failed: 0,
    });
    expect(await deliverPendingMessages(deps, { limit: 1 })).toEqual({
      sent: 1,
      retried: 0,
      failed: 0,
    });
    expect(await deliverPendingMessages(deps, { limit: 1 })).toEqual({
      sent: 0,
      retried: 0,
      failed: 0,
    });
  });

  it('delivers each message once with three concurrent workers', async () => {
    const { db } = database();
    const ids: string[] = [];
    for (let i = 0; i < 30; i += 1) ids.push((await message(db)).id);
    const sends = new Map<string, number>();
    const transport: MailTransport = {
      async send(email) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        sends.set(email.to, (sends.get(email.to) ?? 0) + 1);
      },
    };
    const deps = delivery(db, clock, transport);
    const results = await Promise.all([
      deliverPendingMessages(deps, { limit: 30 }),
      deliverPendingMessages(deps, { limit: 30 }),
      deliverPendingMessages(deps, { limit: 30 }),
    ]);
    expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(30);
    expect(sends.size).toBe(30);
    expect([...sends.values()].every((count) => count === 1)).toBe(true);
    const statuses = await db.orm.public.OutboundMessage.where((m) => m.id.in(ids)).all();
    expect(statuses.every((row) => row.status === 'sent' && row.attempts === 1)).toBe(true);
  });

  it('skips a row another worker has locked instead of waiting for it', async () => {
    const { db } = database();
    const locked = await message(db);
    const free = await message(db);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lockTaken = () => {};
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx.orm.public.OutboundMessage.where({ id: locked.id }).forNoKeyUpdate().all();
      lockTaken();
      await held;
    });
    await taken;
    const { sent, transport } = recorder();
    const worker = deliverPendingMessages(delivery(db, clock, transport));
    const first = await Promise.race([
      worker,
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 2_000)),
    ]);
    release();
    await holder;
    await worker;
    expect(first).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(sent.map((email) => email.to)).toEqual([free.toEmail]);
  });

  it('takes over a stale claim, and fails one already at maxAttempts without sending', async () => {
    const { db } = database();
    const stale = new Date(Date.parse(FIXED_NOW) - STALE_CLAIM_MINUTES * MINUTE);
    const abandoned = await message(db, { status: 'sending', claimedAt: stale, attempts: 1 });
    const busy = await message(db, {
      status: 'sending',
      claimedAt: new Date(Date.parse(FIXED_NOW) - MINUTE),
      attempts: 1,
    });
    const exhausted = await message(db, { status: 'sending', claimedAt: stale, attempts: 5 });
    const { sent, transport } = recorder();
    expect(
      await deliverPendingMessages(delivery(db, clock, transport), { maxAttempts: 5 }),
    ).toEqual({ sent: 1, retried: 0, failed: 1 });
    expect(sent.map((email) => email.to)).toEqual([abandoned.toEmail]);
    const byId = new Map((await db.orm.public.OutboundMessage.all()).map((row) => [row.id, row]));
    expect(byId.get(abandoned.id)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(byId.get(busy.id)).toMatchObject({ status: 'sending', attempts: 1 });
    expect(byId.get(exhausted.id)).toMatchObject({
      status: 'failed',
      attempts: 5,
      lastError: 'Delivery did not finish',
    });
  });

  it('lets a worker whose claim was taken over write nothing (compare-and-set)', async () => {
    const { db } = database();
    const row = await message(db);
    const gates: Array<() => void> = [];
    const outcomes = [new Error('timed out'), null];
    const slow: MailTransport = {
      async send() {
        const outcome = outcomes[gates.length];
        await new Promise<void>((resolve) => gates.push(resolve));
        if (outcome) throw outcome;
      },
    };
    const deps = delivery(db, clock, slow);
    const waitFor = async (count: number) => {
      while (gates.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const state = () => db.orm.public.OutboundMessage.where({ id: row.id }).first();
    // The first worker stalls; past the stale limit a second takes the message over.
    const first = deliverPendingMessages(deps);
    await waitFor(1);
    clock.advance({ minutes: STALE_CLAIM_MINUTES + 1 });
    const second = deliverPendingMessages(deps);
    await waitFor(2);
    expect(await state()).toMatchObject({ status: 'sending', attempts: 2 });
    // The first worker's failure lands while the second still holds the claim: it must not touch it.
    gates[0]?.();
    expect(await first).toEqual({ sent: 0, retried: 0, failed: 0 });
    expect(await state()).toMatchObject({ status: 'sending', attempts: 2, lastError: null });
    gates[1]?.();
    expect(await second).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(await state()).toMatchObject({ status: 'sent', attempts: 2, lastError: null });
  });

  it("does not let a stalled worker's success overwrite a newer claim", async () => {
    const { db } = database();
    const row = await message(db);
    const gates: Array<() => void> = [];
    const transport: MailTransport = {
      send: () => new Promise<void>((resolve) => gates.push(resolve)),
    };
    const deps = delivery(db, clock, transport);
    const waitFor = async (count: number) => {
      while (gates.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const first = deliverPendingMessages(deps);
    await waitFor(1);
    clock.advance({ minutes: STALE_CLAIM_MINUTES + 1 });
    const second = deliverPendingMessages(deps);
    await waitFor(2);
    gates[0]?.();
    expect(await first).toEqual({ sent: 0, retried: 0, failed: 0 });
    const between = await db.orm.public.OutboundMessage.where({ id: row.id }).first();
    expect(between).toMatchObject({ status: 'sending', attempts: 2, sentAt: null });
    gates[1]?.();
    expect(await second).toEqual({ sent: 1, retried: 0, failed: 0 });
  });

  it('never sends a message whose claim another worker took while this one was busy', async () => {
    const { db } = database();
    const a = await message(db);
    const b = await message(db, { availableAt: new Date(Date.parse(FIXED_NOW) + 1) });
    clock.advance({ minutes: 1 });
    const sends = new Map<string, number>();
    const count = (email: OutgoingEmail) => sends.set(email.to, (sends.get(email.to) ?? 0) + 1);
    let resume = () => {};
    let stalled = false;
    const stalling: MailTransport = {
      async send(email) {
        count(email);
        if (stalled) return;
        stalled = true;
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      },
    };
    const quick: MailTransport = {
      async send(email) {
        count(email);
      },
    };
    // The first worker claims both and stalls on its first send; past the stale limit a second
    // worker takes both over and sends them.
    const first = deliverPendingMessages(delivery(db, clock, stalling), { limit: 2 });
    while (!stalled) await new Promise((resolve) => setTimeout(resolve, 5));
    clock.advance({ minutes: STALE_CLAIM_MINUTES + 1 });
    expect(await deliverPendingMessages(delivery(db, clock, quick), { limit: 2 })).toEqual({
      sent: 2,
      retried: 0,
      failed: 0,
    });
    resume();
    expect(await first).toEqual({ sent: 0, retried: 0, failed: 0 });
    // The message in flight at the takeover goes out twice; the one not yet sent goes out once.
    expect(Object.fromEntries(sends)).toEqual({
      [a.toEmail as string]: 2,
      [b.toEmail as string]: 1,
    });
  });

  it('renews the claim right before each send, so a slow batch keeps it', async () => {
    const { db } = database();
    const a = await message(db);
    await message(db, { availableAt: new Date(Date.parse(FIXED_NOW) + 1) });
    clock.advance({ minutes: 1 });
    let rival: Promise<unknown> = Promise.resolve('never ran');
    const transport: MailTransport = {
      async send(email) {
        if (email.to === a.toEmail) {
          clock.advance({ minutes: STALE_CLAIM_MINUTES - 1 });
          return;
        }
        // Past the stale limit of the batch's claim, but not of the claim renewed for this send.
        clock.advance({ minutes: 2 });
        rival = deliverPendingMessages(delivery(db, clock, recorder().transport), { limit: 2 });
        await rival;
      },
    };
    expect(await deliverPendingMessages(delivery(db, clock, transport), { limit: 2 })).toEqual({
      sent: 2,
      retried: 0,
      failed: 0,
    });
    expect(await rival).toEqual({ sent: 0, retried: 0, failed: 0 });
  });

  it('refuses bad options', async () => {
    const { db } = database();
    const deps = delivery(db, clock, recorder().transport);
    for (const options of [
      { limit: 0 },
      { limit: 101 },
      { maxAttempts: 0 },
      { retryDelayMinutes: 0 },
      { bookingId: 'nope' },
    ]) {
      const error = await deliverPendingMessages(deps, options).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HotelError);
      expect((error as HotelError).code).toBe('VALIDATION_FAILED');
    }
  });
});
