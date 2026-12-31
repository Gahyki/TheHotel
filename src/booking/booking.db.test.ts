import { afterEach, expect, it, vi } from 'vitest';
import { listBookingsForAdmin } from '../admin/services.ts';
import { HotelError } from '../core/errors.ts';
import { type HotelSettings, resolveSettings } from '../core/settings.ts';
import type { IsoDate, Locale, LocalizedText, Stay } from '../core/types.ts';
import type { HotelDb } from '../db/client.ts';
import { i18nFor } from '../i18n/i18n.ts';
import { renderPolicyText } from '../i18n/policy-text.ts';
import { getAvailability } from '../inventory/availability.ts';
import { createHold, getHold, releaseHold, sweepExpiredHolds } from '../inventory/holds.ts';
import { enqueueBookingMessage } from '../outbox/enqueue.ts';
import type { BookingMessagePayload } from '../outbox/types.ts';
import {
  type AuthorizeRequest,
  type PaymentOperation,
  type PaymentResult,
  paymentIdempotencyKey,
} from '../payments/port.ts';
import { deferred, waitForLockWaiters } from '../profiles/db-test-helpers.ts';
import { eraseProfile } from '../profiles/store.ts';
import type { GuestInput } from '../profiles/types.ts';
import { createTestAdmin, findInventoryDrift } from '../testing/bookings.ts';
import { createTestClock, FIXED_NOW, type TestClock } from '../testing/clock.ts';
import {
  buildPropertyFixture,
  insertInventory,
  insertPropertyFixture,
  type PropertyFixture,
} from '../testing/fixtures.ts';
import { expireHoldNow } from '../testing/holds.ts';
import { createFakePaymentPort, type FakePaymentPort } from '../testing/payments.ts';
import { TEST_SETTINGS } from '../testing/settings.ts';
import { describeDb } from '../testing/vitest.ts';
import {
  cancelBooking,
  checkInBooking,
  checkOutBooking,
  findBookingByReference,
  getBooking,
  markNoShow,
  previewCancellation,
} from './lifecycle.ts';
import { placeBooking, resolvePendingPayments, retryPayment } from './place.ts';
import { generateBookingReference } from './reference.ts';
import type { PaymentDeps, PlaceBookingInput, PlaceBookingResult } from './types.ts';

vi.mock('./reference.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./reference.ts')>();
  return { ...actual, generateBookingReference: vi.fn(actual.generateBookingReference) };
});

const d = (value: string) => value as IsoDate;
const stayOf = (checkIn: string, checkOut: string) => ({
  checkIn: d(checkIn),
  checkOut: d(checkOut),
});
const leapStay = stayOf('2028-02-28', '2028-03-01');
const one = { adults: 2, children: 0, rooms: 1 };
/** Top tier, flexible rate, for leapStay: 2 x 30,000 + cleaning 3,000 + 10% tax. */
const TOTAL = 69_300;
const FEE_NAME: LocalizedText = {
  en: 'Cleaning fee',
  ja: '清掃料',
  'zh-CN': '清洁费',
  'zh-TW': '清潔費',
  ko: '청소비',
};

const guestInput = (overrides: Partial<GuestInput> = {}): GuestInput => ({
  givenName: '민준',
  familyName: '김',
  givenNameLatin: 'Minjun',
  familyNameLatin: 'Kim',
  email: ' Minjun.Kim@Example.com ',
  phone: '+82 10-1234-5678',
  locale: 'ko',
  marketingEmailConsent: true,
  specialRequests: 'Late arrival',
  ...overrides,
});

function codeOf(error: unknown): string {
  return error instanceof HotelError ? error.code : String(error);
}

function failure(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => codeOf(error),
  );
}

interface Scenario {
  db: HotelDb;
  deps: PaymentDeps;
  clock: TestClock;
  port: FakePaymentPort;
  fixture: PropertyFixture;
  roomTypeId: string;
  ratePlanId: string;
  nonRefundablePlanId: string;
  hold(input?: { stay?: Stay; ratePlanId?: string; clientKey?: string }): Promise<string>;
  place(holdId: string, input?: Partial<PlaceBookingInput>): Promise<PlaceBookingResult>;
  free(stay?: Stay): Promise<number>;
  calls(operation: PaymentOperation | 'retrieve'): string[];
  attempts(bookingId: string): Promise<Array<[string, number, string]>>;
  booking(holdId: string): Promise<{ id: string; status: string } & Record<string, unknown>>;
}

let n = 300;

async function scenario(
  database: () => { db: HotelDb; truncate(): Promise<void> },
  options: {
    total?: number;
    settings?: Partial<HotelSettings>;
    timeoutsApplied?: boolean;
    authorizeCaptures?: boolean;
    fixture?: Omit<Parameters<typeof buildPropertyFixture>[0], 'n'>;
  } = {},
): Promise<Scenario> {
  const { db, truncate } = database();
  await truncate();
  n += 1;
  const fixture = buildPropertyFixture({ n, ...options.fixture });
  await insertPropertyFixture(db, fixture);
  await db.orm.public.PropertyFee.where({ propertyId: fixture.property.id }).updateAndCount({
    name: FEE_NAME,
  });
  const roomType = fixture.roomTypes[0];
  const [flex, nonRefundable] = fixture.ratePlans;
  if (!roomType || !flex || !nonRefundable) throw new Error('fixture shape');
  await insertInventory(db, {
    roomTypeId: roomType.id,
    from: d('2028-02-26'),
    to: d('2028-03-04'),
    total: options.total ?? 1,
  });
  const clock = createTestClock();
  const port = createFakePaymentPort({
    clock,
    timeoutsApplied: options.timeoutsApplied,
    authorizeCaptures: options.authorizeCaptures,
  });
  const deps: PaymentDeps = {
    db,
    clock,
    settings: resolveSettings({ ...TEST_SETTINGS, ...options.settings }),
    payments: port,
  };
  return {
    db,
    deps,
    clock,
    port,
    fixture,
    roomTypeId: roomType.id,
    ratePlanId: flex.id,
    nonRefundablePlanId: nonRefundable.id,
    async hold(input = {}) {
      const hold = await createHold(deps, {
        ratePlanId: input.ratePlanId ?? flex.id,
        stay: input.stay ?? leapStay,
        occupancy: one,
        clientKey: input.clientKey ?? null,
      });
      return hold.id;
    },
    place: (holdId, input = {}) =>
      placeBooking(deps, {
        holdId,
        guest: guestInput(),
        payment: { method: 'card', token: 'tok_test' },
        acceptTerms: true,
        clientIp: '203.0.113.9',
        ...input,
      }),
    async free(stay = leapStay) {
      const [result] = await getAvailability(deps, { roomTypeIds: [roomType.id], stay });
      return result?.availableRooms ?? -1;
    },
    calls: (operation) =>
      port.calls.filter((call) => call.operation === operation).map((call) => call.idempotencyKey),
    async attempts(bookingId) {
      const view = await getBooking(deps, bookingId);
      return view.payment.attempts.map((a) => [a.operation, a.attemptNo, a.status]);
    },
    async booking(holdId) {
      const row = await db.orm.public.Booking.where({ holdId }).first();
      if (!row) throw new Error('no booking for hold');
      return row;
    },
  };
}

const key = (bookingId: string, operation: PaymentOperation, attemptNo = 1) =>
  paymentIdempotencyKey(bookingId, operation, attemptNo);

/** A lookup that got no answer in time: the provider may or may not have the payment. */
const TIMED_OUT: PaymentResult = { outcome: 'timeout', operation: 'authorize', elapsedMs: 30_000 };

/** A lookup that failed for its own reason (the adapter's key was refused): not a record. */
const LOOKUP_FAILED: PaymentResult = {
  outcome: 'error',
  operation: 'authorize',
  errorCode: 'unauthorized',
  message: 'Invalid API key.',
  retryable: false,
  providerResponse: {},
};

const DECLINED: PaymentResult = {
  outcome: 'declined',
  operation: 'authorize',
  declineCode: 'card_declined',
  message: 'Declined.',
  providerReference: null,
  providerResponse: {},
};

/** An authorize that never answers, as when the process stops while it is in flight. */
const stopsInFlight = (sent: { resolve: () => void }) => () => {
  sent.resolve();
  return new Promise<PaymentResult>(() => {});
};

async function payloads(db: HotelDb, bookingId: string) {
  const rows = await db.orm.public.OutboundMessage.where({ bookingId })
    .orderBy((m) => m.kind.asc())
    .all();
  return rows.map((row) => ({ ...row, payload: row.payload as unknown as BookingMessagePayload }));
}

describeDb('placeBooking and retryPayment', (database) => {
  let current: Scenario | undefined;
  const setup = async (options?: Parameters<typeof scenario>[1]) => {
    current = await scenario(database, options);
    return current;
  };
  afterEach(async () => {
    if (current) expect(await findInventoryDrift(current.db)).toEqual([]);
    current = undefined;
  });

  it("checks the guest's names by the site's rules", async () => {
    const s = await setup({
      settings: { guestNames: { latinForm: 'required', familyName: 'required' } },
    });
    const holdId = await s.hold();
    const unromanized = guestInput({ givenNameLatin: null, familyNameLatin: null });
    expect(await s.place(holdId, { guest: unromanized }).catch((e: unknown) => e)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [
          { path: 'guest.givenNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
          { path: 'guest.familyNameLatin', code: 'NAME_ROMANIZATION_REQUIRED' },
        ],
      },
    });
    expect(await s.free()).toBe(0);
  });

  it("writes the property's address in emails by the site's formatter", async () => {
    const s = await setup({
      settings: {
        formatPropertyAddress: (address, locale) => `${locale}: ${address.addressLine1}`,
      },
    });
    const placed = await s.place(await s.hold());
    const [message] = await payloads(s.db, placed.booking.id);
    expect(message?.payload.propertyAddress).toBe(`ko: ${s.fixture.property.addressLine1}`);
  });

  it("confirms a payment whose email the site's address formatter cannot write", async () => {
    const s = await setup({
      settings: {
        formatPropertyAddress: () => {
          throw new Error('site formatter bug');
        },
      },
    });
    const placed = await s.place(await s.hold());
    expect(placed).toMatchObject({ outcome: 'confirmed' });
    const [message] = await payloads(s.db, placed.booking.id);
    expect(message?.payload.propertyAddress).toContain(s.fixture.property.addressLine1);
  });

  it('books a guest with one name and no Latin form where the site allows it', async () => {
    const s = await setup({
      settings: { guestNames: { latinForm: 'optional', familyName: 'optional' } },
    });
    const authorize = vi.spyOn(s.port, 'authorize');
    s.port.queue('authorize', 'action_required');
    const pending = await s.place(await s.hold(), {
      guest: guestInput({
        givenName: 'ဗိုလ်',
        familyName: null,
        givenNameLatin: null,
        familyNameLatin: null,
      }),
    });
    expect(pending.outcome).toBe('action_required');
    expect(authorize.mock.calls[0]?.[0].customer.name).toBe('ဗိုလ်');
    // The payment settles in a later request, which takes the guest from the stored booking.
    s.port.completeAction(key(pending.booking.id, 'authorize'), 'success');
    s.clock.advance({ seconds: 120 });
    await resolvePendingPayments(s.deps, { bookingId: pending.booking.id });
    const placed = { booking: await getBooking(s.deps, pending.booking.id) };
    expect(placed.booking.status).toBe('confirmed');
    expect(await s.booking(placed.booking.holdId)).toMatchObject({
      guestGivenName: 'ဗိုလ်',
      guestFamilyName: null,
      guestGivenNameLatin: null,
      guestFamilyNameLatin: null,
    });
    const profile = await s.db.orm.public.GuestProfile.where({
      id: placed.booking.guestProfileId,
    }).first();
    expect(profile).toMatchObject({
      givenName: 'ဗိုလ်',
      familyName: null,
      nameScript: 'Mymr',
      detailsBookingId: placed.booking.id,
    });
    const [message] = await payloads(s.db, placed.booking.id);
    expect(message?.payload.guestName).toBe('ဗိုလ်');
  });

  it('confirms, captures, books the nights, refreshes the profile and queues one email', async () => {
    const s = await setup();
    const holdId = await s.hold({ clientKey: 'c'.repeat(64) });
    const result = await s.place(holdId);
    expect(result.outcome).toBe('confirmed');
    const booking = result.booking;
    expect(booking).toMatchObject({
      status: 'confirmed',
      holdId,
      stay: leapStay,
      nights: 2,
      locale: 'ko',
      guest: { givenName: '민준', email: 'minjun.kim@example.com', phoneE164: '+821012345678' },
      specialRequests: 'Late arrival',
      quote: { total: TOTAL },
      policy: { locale: 'ko', snapshot: { checkInAt: '2028-02-28T03:00:00.000Z' } },
      checkInAt: new Date('2028-02-28T03:00:00.000Z'),
      holdExpiresAt: null,
      payment: { method: 'card', paidAmount: TOTAL, refundedAmount: 0, declines: 0 },
      cancellation: null,
      confirmedAt: s.clock.now(),
    });
    expect(booking.reference).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(booking.policy.text).toBe(
      renderPolicyText(booking.policy.snapshot, 'ko', i18nFor(s.deps.settings)),
    );
    expect(booking.policy.text).toContain('2028년 2월 26일');
    // The fixtures' Etc/GMT-12 by its offset: 12 hours ahead of UTC.
    expect(booking.policy.text).toContain('(GMT+12:00)');
    expect(await s.attempts(booking.id)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['capture', 1, 'succeeded'],
    ]);
    expect(s.calls('authorize')).toEqual([key(booking.id, 'authorize')]);
    expect(s.calls('capture')).toEqual([key(booking.id, 'capture')]);
    expect(await s.db.orm.public.Hold.where({ id: holdId }).first()).toMatchObject({
      status: 'converted',
      clientKey: null,
      releasedAt: null,
    });
    const nights = await s.db.orm.public.NightAllocation.where({ holdId }).all();
    expect(nights.map((a) => [a.bookingId, a.expiresAt, a.releasedAt])).toEqual([
      [booking.id, null, null],
      [booking.id, null, null],
    ]);
    const profile = await s.db.orm.public.GuestProfile.where({
      id: booking.guestProfileId,
    }).first();
    expect(profile).toMatchObject({
      email: 'minjun.kim@example.com',
      detailsBookingId: booking.id,
      marketingEmailConsent: true,
    });
    const [message, ...others] = await payloads(s.db, booking.id);
    expect(others).toEqual([]);
    expect(message).toMatchObject({
      kind: 'booking_confirmation',
      status: 'pending',
      dedupeKey: `booking_confirmation:${booking.id}`,
      toEmail: 'minjun.kim@example.com',
      locale: 'ko',
      payload: { reference: booking.reference, status: 'confirmed', guestName: '김민준' },
    });
    expect(message?.payload.lines.find((line) => line.kind === 'fee')?.name).toBe('청소비');
    expect(s.port.calls.find((call) => call.operation === 'authorize')).toBeDefined();
    expect(await s.free()).toBe(0);
  });

  it('sends the guest, amount, method, a token of the longest kind and booking to authorize', async () => {
    const s = await setup();
    const requests: unknown[] = [];
    const authorize = s.port.authorize;
    s.deps.payments = {
      ...s.port,
      authorize: (request) => {
        requests.push(request);
        return authorize(request);
      },
    };
    const token = '😀'.repeat(2048);
    const result = await s.place(await s.hold(), { payment: { method: 'qr_wallet', token } });
    expect(requests).toEqual([
      {
        idempotencyKey: key(result.booking.id, 'authorize'),
        amount: TOTAL,
        currency: 'USD',
        method: 'qr_wallet',
        paymentToken: token,
        bookingReference: result.booking.reference,
        description: `Test Property ${n}, 2028-02-28 – 2028-03-01`,
        customer: {
          email: 'minjun.kim@example.com',
          name: 'Minjun Kim',
          phoneE164: '+821012345678',
          ip: '203.0.113.9',
        },
        metadata: {
          bookingId: result.booking.id,
          attemptNo: '1',
          reference: result.booking.reference,
        },
      },
    ]);
  });

  it('declines twice, then the third decline exhausts the attempts and frees the rooms', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined', 'declined', 'declined');
    const holdId = await s.hold();
    const first = await s.place(holdId);
    expect(first).toMatchObject({
      outcome: 'declined',
      declineCode: 'card_declined',
      attemptsLeft: 2,
    });
    expect(first.booking.status).toBe('pending');
    expect(await s.free()).toBe(0);
    const second = await retryPayment(s.deps, {
      bookingId: first.booking.id,
      payment: { method: 'card', token: 'tok_second' },
    });
    expect(second).toMatchObject({ outcome: 'declined', attemptsLeft: 1 });
    const third = await retryPayment(s.deps, {
      bookingId: first.booking.id,
      payment: { method: 'qr_wallet' },
    });
    expect(third).toMatchObject({ outcome: 'failed', reason: 'attempts_exhausted' });
    expect(third.booking).toMatchObject({
      status: 'cancelled',
      payment: { method: 'qr_wallet', declines: 3, paidAmount: 0 },
      cancellation: { by: 'system', code: 'attempts_exhausted', fee: null },
    });
    expect(s.calls('authorize')).toEqual(
      [1, 2, 3].map((i) => key(first.booking.id, 'authorize', i)),
    );
    expect(await s.db.orm.public.Hold.where({ id: holdId }).first()).toMatchObject({
      status: 'released',
      releaseReason: 'payment_failed',
    });
    expect(await s.free()).toBe(1);
    const before = s.port.calls.length;
    expect(await s.place(holdId)).toMatchObject({
      outcome: 'failed',
      reason: 'attempts_exhausted',
    });
    expect(await retryPayment(s.deps, { bookingId: first.booking.id })).toMatchObject({
      outcome: 'failed',
      reason: 'attempts_exhausted',
    });
    expect(s.port.calls.length).toBe(before);
  });

  it('looks a timed-out payment up before anything else, so it is charged once', async () => {
    const s = await setup({ timeoutsApplied: true });
    s.port.queue('authorize', 'timeout');
    const placed = await s.place(await s.hold());
    expect(placed).toMatchObject({ outcome: 'pending', reason: 'timeout' });
    expect(await s.attempts(placed.booking.id)).toEqual([['authorize', 1, 'timed_out']]);
    const retried = await retryPayment(s.deps, { bookingId: placed.booking.id });
    expect(retried.outcome).toBe('confirmed');
    expect(s.port.applied('authorize')).toEqual([key(placed.booking.id, 'authorize')]);
    expect(s.calls('authorize')).toHaveLength(1);
    expect(s.calls('retrieve')).toEqual([key(placed.booking.id, 'authorize')]);
  });

  it('resends a timed-out payment the provider never saw with the same key', async () => {
    const s = await setup();
    s.port.queue('authorize', 'timeout');
    const placed = await s.place(await s.hold());
    const retried = await retryPayment(s.deps, { bookingId: placed.booking.id });
    expect(retried.outcome).toBe('confirmed');
    expect(s.calls('authorize')).toEqual([
      key(placed.booking.id, 'authorize'),
      key(placed.booking.id, 'authorize'),
    ]);
    expect(s.port.applied('authorize')).toHaveLength(1);
  });

  it('answers a second placeBooking on the same hold with PAYMENT_IN_PROGRESS while paying', async () => {
    const s = await setup();
    const holdId = await s.hold();
    const release = s.port.pause('authorize');
    const runs = [s.place(holdId), s.place(holdId)].map((run) =>
      run.then(
        (result) => ({ result, code: null }),
        (error: unknown) => ({ result: null, code: codeOf(error) }),
      ),
    );
    const first = await Promise.race(runs);
    expect(first.code).toBe('PAYMENT_IN_PROGRESS');
    release();
    const settled = await Promise.all(runs);
    expect(settled.map((r) => r.result?.outcome ?? r.code).sort()).toEqual([
      'PAYMENT_IN_PROGRESS',
      'confirmed',
    ]);
    expect(s.calls('authorize')).toHaveLength(1);
    expect(await s.db.orm.public.Booking.where({ holdId }).all()).toHaveLength(1);
  });

  it('keeps an action open until the guest finishes it', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required', 'action_required');
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    expect(placed).toMatchObject({
      outcome: 'action_required',
      action: { type: 'redirect' },
      booking: { status: 'pending' },
    });
    if (placed.outcome !== 'action_required') throw new Error('expected an action');
    expect(placed.holdExpiresAt).toEqual(new Date(s.clock.now().getTime() + 15 * 60_000));
    expect(await failure(releaseHold(s.deps, holdId, 'guest_abandoned'))).toBe(
      'PAYMENT_IN_PROGRESS',
    );
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'action_required',
    });
    s.port.completeAction(key(placed.booking.id, 'authorize'), 'success');
    const done = await retryPayment(s.deps, { bookingId: placed.booking.id });
    expect(done.outcome).toBe('confirmed');
    expect(s.calls('capture')).toHaveLength(1);

    const other = await s.hold({ stay: stayOf('2028-03-01', '2028-03-02') });
    const second = await s.place(other);
    s.port.completeAction(key(second.booking.id, 'authorize'), 'declined');
    expect(await retryPayment(s.deps, { bookingId: second.booking.id })).toMatchObject({
      outcome: 'declined',
      declineCode: 'wallet_cancelled',
      attemptsLeft: 2,
    });
  });

  it('settles a finished wallet payment once when the guest and the resolver race', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    s.port.completeAction(key(bookingId, 'authorize'), 'success');
    s.clock.advance({ seconds: 120 });
    const [guest, resolver] = await Promise.all([
      retryPayment(s.deps, { bookingId }),
      resolvePendingPayments(s.deps, { bookingId }),
      resolvePendingPayments(s.deps, { bookingId }),
    ]);
    expect(guest.outcome).toBe('confirmed');
    expect(resolver.cancelled).toBe(0);
    expect(s.calls('retrieve').length).toBeGreaterThanOrEqual(2);
    expect(s.calls('capture')).toEqual([key(bookingId, 'capture')]);
    expect(s.calls('cancel_authorization')).toEqual([]);
    expect(s.calls('refund')).toEqual([]);
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['capture', 1, 'succeeded'],
    ]);
    expect(await payloads(s.db, bookingId)).toHaveLength(1);
  });

  it('answers a wallet return from the booking when the resolver settled it first', async () => {
    const s = await setup({ authorizeCaptures: true });
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    s.port.completeAction(key(bookingId, 'authorize'), 'success');
    s.clock.advance({ seconds: 120 });
    // the resolver confirms after the guest read the open attempt, before the return is stored
    const transaction = s.db.transaction.bind(s.db);
    const transactions = vi.spyOn(s.db, 'transaction').mockImplementationOnce((async (run) => {
      await resolvePendingPayments(s.deps, { bookingId });
      return transaction(run);
    }) as HotelDb['transaction']);
    const returned = await retryPayment(s.deps, {
      bookingId,
      providerReturn: { return_token: 'pg-1' },
    });
    transactions.mockRestore();
    expect(returned).toMatchObject({
      outcome: 'confirmed',
      booking: { status: 'confirmed', payment: { paidAmount: TOTAL, refundedAmount: 0 } },
    });
    expect(await s.attempts(bookingId)).toEqual([['authorize', 1, 'succeeded']]);
    expect(s.calls('retrieve')).toEqual([key(bookingId, 'authorize')]);
    expect(s.calls('refund')).toEqual([]);
  });

  it('stores the provider return on the attempt and sends it, with the reference, to retrieve', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    const providerReturn = { return_token: 'pg-123', state: 'approved' };
    const retried = await retryPayment(s.deps, { bookingId, providerReturn });
    expect(retried.outcome).toBe('action_required');
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt?.providerReturn).toEqual(providerReturn);
    const expected = {
      idempotencyKey: key(bookingId, 'authorize'),
      operation: 'authorize',
      providerReference: attempt?.providerReference,
      method: 'redirect_wallet',
      amount: TOTAL,
      currency: 'USD',
      providerReturn,
    };
    expect(attempt?.providerReference).toMatch(/^fake_/);
    s.clock.advance({ seconds: 120 });
    await resolvePendingPayments(s.deps, { bookingId });
    const retrieves = s.port.calls.flatMap((call) => ('request' in call ? [call.request] : []));
    expect(retrieves).toEqual([expected, expected]);
    s.port.completeAction(key(bookingId, 'authorize'), 'success');
    expect(await resolvePendingPayments(s.deps, { bookingId })).toEqual({
      settled: 2,
      confirmed: 1,
      cancelled: 0,
      captured: 1,
      refunded: 0,
      failed: 0,
    });
    expect((await getBooking(s.deps, bookingId)).status).toBe('confirmed');
  });

  it('keeps a stored provider return whose lookup failed: a later or empty one never replaces it', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    const real = { return_token: 'pg-123', state: 'approved' };
    // A reload of a return page whose query is gone is no return: nothing is stored.
    await retryPayment(s.deps, { bookingId, providerReturn: {} });
    expect(
      (await s.db.orm.public.PaymentAttempt.where({ bookingId }).first())?.providerReturn,
    ).toBe(null);
    // The provider is down: every approve call times out, the attempt stays open with the return.
    const retrieve = vi.spyOn(s.port, 'retrieve').mockResolvedValue(TIMED_OUT);
    await retryPayment(s.deps, { bookingId, providerReturn: real });
    const later = [{}, { return_token: 'junk' }, { return_token: 'pg-123' }];
    for (const providerReturn of later as Array<Record<string, string>>) {
      await retryPayment(s.deps, { bookingId, providerReturn });
    }
    // The same pairs in another order are the same return.
    await retryPayment(s.deps, {
      bookingId,
      providerReturn: { state: 'approved', return_token: 'pg-123' },
    });
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt?.providerReturn).toEqual(real);
    expect(retrieve.mock.calls.map(([request]) => request.providerReturn)).toEqual(
      Array.from({ length: 5 }, () => real),
    );
  });

  it('tries a later provider return once the stored one leaves the action open', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    const junk = { return_token: 'junk' };
    const real = { return_token: 'pg-123' };
    // The provider approves only with the token it sent the guest back with.
    let approved = false;
    const retrieve = s.port.retrieve;
    const lookups = vi.spyOn(s.port, 'retrieve').mockImplementation(async (request) => {
      if (!approved && request.providerReturn?.return_token === real.return_token) {
        approved = true;
        s.port.completeAction(request.idempotencyKey, 'success');
      }
      return retrieve(request);
    });
    // Junk first: anyone with the booking id, or a provider's link back that finished nothing.
    expect(await retryPayment(s.deps, { bookingId, providerReturn: junk })).toMatchObject({
      outcome: 'action_required',
    });
    expect(await retryPayment(s.deps, { bookingId, providerReturn: real })).toMatchObject({
      outcome: 'confirmed',
    });
    expect(lookups.mock.calls.map(([request]) => request.providerReturn)).toEqual([
      junk,
      junk,
      real,
    ]);
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt).toMatchObject({ status: 'succeeded', providerReturn: real });
  });

  it('tries a later provider return after the hold expired, and abandons only if it finishes nothing', async () => {
    for (const [later, finishes] of [
      ['pg-123', true],
      ['junk-2', false],
    ] as const) {
      const s = await setup();
      s.port.queue('authorize', 'action_required');
      const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
      const bookingId = placed.booking.id;
      let approved = false;
      const retrieve = s.port.retrieve;
      const lookups = vi.spyOn(s.port, 'retrieve').mockImplementation(async (request) => {
        if (!approved && request.providerReturn?.return_token === 'pg-123') {
          approved = true;
          s.port.completeAction(request.idempotencyKey, 'success');
        }
        return retrieve(request);
      });
      await retryPayment(s.deps, { bookingId, providerReturn: { return_token: 'junk' } });
      // The guest approves at the wallet after the hold expired, before the resolver ran.
      s.clock.advance({ minutes: 16 });
      const answered = await retryPayment(s.deps, {
        bookingId,
        providerReturn: { return_token: later },
      });
      expect(answered, later).toMatchObject(
        finishes ? { outcome: 'confirmed' } : { outcome: 'failed', reason: 'hold_expired' },
      );
      expect(lookups.mock.calls.map(([request]) => request.providerReturn?.return_token)).toEqual([
        'junk',
        'junk',
        later,
      ]);
      expect(await s.attempts(bookingId)).toEqual(
        finishes
          ? [
              ['authorize', 1, 'succeeded'],
              ['capture', 1, 'succeeded'],
            ]
          : [
              ['authorize', 1, 'failed'],
              ['cancel_authorization', 1, 'succeeded'],
            ],
      );
      expect(await s.free()).toBe(finishes ? 0 : 1);
    }
  });

  it('keeps a later provider return for the resolver when its own lookup fails', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    const junk = { return_token: 'junk' };
    const real = { return_token: 'pg-123' };
    await retryPayment(s.deps, { bookingId, providerReturn: junk });
    // The stored junk leaves the action open, at a new session; then the approve call with the
    // guest's token times out.
    const retrieve = s.port.retrieve;
    const reopened = { type: 'redirect' as const, url: 'https://pay.example.test/fake_new' };
    vi.spyOn(s.port, 'retrieve')
      .mockImplementationOnce(async (request) => {
        const open = await retrieve(request);
        return open && { ...open, providerReference: 'fake_new', action: reopened };
      })
      .mockResolvedValueOnce(TIMED_OUT)
      .mockImplementation(async (request) => {
        if (request.providerReturn?.return_token === real.return_token) {
          s.port.completeAction(request.idempotencyKey, 'success');
        }
        return retrieve(request);
      });
    expect(await retryPayment(s.deps, { bookingId, providerReturn: real })).toMatchObject({
      outcome: 'action_required',
    });
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt).toMatchObject({
      status: 'requires_action',
      providerReturn: real,
      providerReference: 'fake_new',
      action: reopened,
    });
    s.clock.advance({ seconds: 120 });
    expect(await resolvePendingPayments(s.deps, { bookingId })).toMatchObject({ confirmed: 1 });
  });

  it('replaces no provider return once a settler ended the action', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    const junk = { return_token: 'junk' };
    await retryPayment(s.deps, { bookingId, providerReturn: junk });
    s.clock.advance({ seconds: 120 });
    // After the guest's lookup with the stored return, the resolver confirms before the replacement.
    const transaction = s.db.transaction.bind(s.db);
    vi.spyOn(s.db, 'transaction')
      .mockImplementationOnce(transaction)
      .mockImplementationOnce((async (run) => {
        s.port.completeAction(key(bookingId, 'authorize'), 'success');
        await resolvePendingPayments(s.deps, { bookingId });
        return transaction(run);
      }) as HotelDb['transaction']);
    const returned = await retryPayment(s.deps, {
      bookingId,
      providerReturn: { return_token: 'pg-123' },
    });
    expect(returned).toMatchObject({ outcome: 'confirmed' });
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['capture', 1, 'succeeded'],
    ]);
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt?.providerReturn).toEqual(junk);
  });

  it('replaces a stored provider return the resolver moved back in its queue meanwhile', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    const junk = { return_token: 'junk' };
    const real = { return_token: 'pg-123' };
    await retryPayment(s.deps, { bookingId, providerReturn: junk });
    s.clock.advance({ seconds: 120 });
    // During the guest's lookup the resolver's own one rejects, so it moves the attempt back.
    const retrieve = s.port.retrieve;
    const lookups = vi
      .spyOn(s.port, 'retrieve')
      .mockImplementationOnce(async (request) => {
        expect(await resolvePendingPayments(s.deps, { bookingId })).toMatchObject({ failed: 1 });
        return retrieve(request);
      })
      .mockRejectedValueOnce(new Error('adapter bug'));
    expect((await retryPayment(s.deps, { bookingId, providerReturn: real })).outcome).toBe(
      'action_required',
    );
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt).toMatchObject({ providerReturn: real, requestedAt: s.clock.now() });
    expect(lookups.mock.calls.map(([request]) => request.providerReturn)).toEqual([
      junk,
      junk,
      real,
    ]);
  });

  it('keeps a stored provider return another request replaced while it was looked up', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    await retryPayment(s.deps, { bookingId, providerReturn: { return_token: 'first' } });
    // Two returns look up the stored one at once: the first to replace it wins.
    const retrieve = s.port.retrieve;
    const looked = deferred();
    const go = deferred();
    let waiting = 0;
    vi.spyOn(s.port, 'retrieve').mockImplementation(async (request) => {
      if (request.providerReturn?.return_token === 'first') {
        waiting += 1;
        if (waiting === 2) looked.resolve();
        await go.promise;
      }
      return retrieve(request);
    });
    const a = retryPayment(s.deps, { bookingId, providerReturn: { return_token: 'a' } });
    const b = retryPayment(s.deps, { bookingId, providerReturn: { return_token: 'b' } });
    await looked.promise;
    go.resolve();
    expect((await a).outcome).toBe('action_required');
    expect((await b).outcome).toBe('action_required');
    const stored = (await s.db.orm.public.PaymentAttempt.where({ bookingId }).first())
      ?.providerReturn as Record<string, string>;
    expect(['a', 'b']).toContain(stored.return_token);
    const tried = s.port.calls.flatMap((call) =>
      'request' in call ? [call.request.providerReturn?.return_token] : [],
    );
    expect(tried.sort()).toEqual(['first', 'first', 'first', stored.return_token].sort());
  });

  it('refuses from a direct call a provider return Postgres cannot store', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    for (const providerReturn of [{ a: 'x\u0000y' }, { a: 'x\ud800y' }]) {
      await expect(retryPayment(s.deps, { bookingId, providerReturn })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: 'providerReturn', code: 'VALIDATION_FAILED' }] },
      });
    }
    expect(await s.attempts(bookingId)).toEqual([['authorize', 1, 'requires_action']]);
    const unknown = '00000000-0000-4000-8000-000000000000';
    const payment = { method: 'card' as const, token: 'x\u0000y' };
    expect(await failure(retryPayment(s.deps, { bookingId: unknown, payment }))).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('keeps a wallet return that arrives while the resolver moves its attempt back', async () => {
    const s = await setup();
    const { url } = database();
    s.port.queue('authorize', 'action_required');
    const placed = await s.place(await s.hold(), { payment: { method: 'redirect_wallet' } });
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 3 });
    // The resolver's move and then the guest's store wait on this lock, after both read the attempt.
    const locked = deferred();
    const release = deferred();
    const blocker = s.db.transaction(async (tx) => {
      await tx.orm.public.Hold.where({ id: placed.booking.holdId }).forNoKeyUpdate().first();
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    vi.spyOn(s.port, 'retrieve').mockRejectedValueOnce(new Error('adapter bug'));
    const resolver = resolvePendingPayments(s.deps);
    await waitForLockWaiters(url, 1);
    const providerReturn = { return_token: 'pg-123' };
    const guest = retryPayment(s.deps, { bookingId, providerReturn });
    await waitForLockWaiters(url, 2);
    release.resolve();
    await blocker;
    expect(await resolver).toMatchObject({ failed: 1 });
    expect((await guest).outcome).toBe('action_required');
    const attempt = await s.db.orm.public.PaymentAttempt.where({ bookingId }).first();
    expect(attempt).toMatchObject({ providerReturn, requestedAt: s.clock.now() });
  });

  it('ends an abandoned wallet session once the hold expires', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const holdId = await s.hold();
    const placed = await s.place(holdId, { payment: { method: 'app_wallet' } });
    const bookingId = placed.booking.id;
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0, cancelled: 0 });
    expect(s.calls('retrieve')).toEqual([]);
    s.clock.advance({ seconds: 120 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0, cancelled: 0 });
    expect(s.calls('retrieve')).toEqual([key(bookingId, 'authorize')]);
    await expireHoldNow(s.db, holdId, s.clock.now());
    expect(await resolvePendingPayments(s.deps)).toEqual({
      settled: 2,
      confirmed: 0,
      cancelled: 1,
      captured: 0,
      refunded: 0,
      failed: 0,
    });
    const view = await getBooking(s.deps, bookingId);
    expect(view).toMatchObject({
      status: 'cancelled',
      cancellation: { by: 'system', code: 'hold_expired' },
    });
    expect(view.payment.attempts).toMatchObject([
      { operation: 'authorize', status: 'failed', errorCode: 'action_expired', retryable: false },
      { operation: 'cancel_authorization', status: 'succeeded', method: 'app_wallet' },
    ]);
    expect(s.calls('cancel_authorization')).toEqual([key(bookingId, 'cancel_authorization')]);
    expect(await s.free()).toBe(1);
    expect(await retryPayment(s.deps, { bookingId })).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
    });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0 });
  });

  it('ends an abandoned session after the sweep, and when the guest returns too late', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required', 'action_required');
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    s.clock.advance({ minutes: 15 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    expect((await getBooking(s.deps, placed.booking.id)).status).toBe('pending');
    expect(await s.free()).toBe(1);
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
    });
    expect(s.calls('cancel_authorization')).toHaveLength(1);

    const other = await s.hold();
    const late = await s.place(other);
    s.clock.advance({ minutes: 16 });
    await resolvePendingPayments(s.deps);
    expect((await getBooking(s.deps, late.booking.id)).cancellation?.code).toBe('hold_expired');
  });

  it('cancels the session retrieve reports when it abandons an action whose answer was lost', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementationOnce(async (request) => {
      await authorize(request);
      return TIMED_OUT;
    });
    const cancels = vi.spyOn(s.port, 'cancelAuthorization');
    const placed = await s.place(await s.hold(), { payment: { method: 'app_wallet' } });
    const bookingId = placed.booking.id;
    expect(placed).toMatchObject({ outcome: 'pending', reason: 'timeout' });
    s.clock.advance({ minutes: 15 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 2, cancelled: 1 });
    const abandoned = await s.db.orm.public.PaymentAttempt.where({
      bookingId,
      operation: 'authorize',
    }).first();
    expect(abandoned).toMatchObject({ status: 'failed', errorCode: 'action_expired' });
    expect(abandoned?.providerReference).toMatch(/^fake_/);
    expect(cancels.mock.calls.map(([request]) => request)).toEqual([
      {
        idempotencyKey: key(bookingId, 'cancel_authorization'),
        method: abandoned?.method,
        providerReference: abandoned?.providerReference,
      },
    ]);
  });

  it('undoes, exactly once, a wallet payment the guest finished as the session was abandoned', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    s.port.queue('cancel_authorization', 'declined');
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    const bookingId = placed.booking.id;
    s.clock.advance({ seconds: 120 });
    await expireHoldNow(s.db, holdId, s.clock.now());
    const release = s.port.pause('cancel_authorization');
    const resolving = resolvePendingPayments(s.deps);
    await vi.waitFor(() => expect(s.calls('cancel_authorization')).toHaveLength(1));
    s.port.completeAction(key(bookingId, 'authorize'), 'success');
    release();
    await resolving;
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['cancel_authorization', 1, 'declined'],
      ['cancel_authorization', 2, 'succeeded'],
    ]);
    expect(s.port.applied('cancel_authorization')).toEqual([
      key(bookingId, 'cancel_authorization', 2),
    ]);
    const calls = s.port.calls.length;
    await resolvePendingPayments(s.deps);
    expect(s.port.calls.length).toBe(calls);
    expect(await getBooking(s.deps, bookingId)).toMatchObject({
      status: 'cancelled',
      cancellation: { code: 'hold_expired' },
      payment: { paidAmount: 0, refundedAmount: 0 },
    });
    expect(await s.free()).toBe(1);
  });

  it('refunds, exactly once, a charged wallet payment finished as the session was abandoned', async () => {
    const s = await setup({ authorizeCaptures: true });
    s.port.queue('authorize', 'action_required');
    s.port.queue('cancel_authorization', 'error');
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 15 });
    const release = s.port.pause('cancel_authorization');
    const resolving = resolvePendingPayments(s.deps);
    await vi.waitFor(() => expect(s.calls('cancel_authorization')).toHaveLength(1));
    s.port.completeAction(key(bookingId, 'authorize'), 'success');
    release();
    await resolving;
    await resolvePendingPayments(s.deps);
    expect(s.port.applied('refund')).toEqual([key(bookingId, 'refund')]);
    expect(s.port.applied('cancel_authorization')).toEqual([]);
    expect(await getBooking(s.deps, bookingId)).toMatchObject({
      status: 'cancelled',
      payment: { paidAmount: TOTAL, refundedAmount: TOTAL },
    });
  });

  it.each([
    ['times out', TIMED_OUT],
    ['fails', LOOKUP_FAILED],
  ])(
    'keeps asking about an abandoned payment whose cancel failed while its lookup %s',
    async (_, lookup) => {
      const s = await setup();
      s.port.queue('authorize', 'action_required');
      s.port.queue('cancel_authorization', 'declined');
      const placed = await s.place(await s.hold());
      const bookingId = placed.booking.id;
      s.clock.advance({ minutes: 15 });
      const retrieve = s.port.retrieve;
      vi.spyOn(s.port, 'retrieve').mockImplementationOnce(retrieve).mockResolvedValueOnce(lookup);
      const release = s.port.pause('cancel_authorization');
      const resolving = resolvePendingPayments(s.deps);
      await vi.waitFor(() => expect(s.calls('cancel_authorization')).toHaveLength(1));
      s.port.completeAction(key(bookingId, 'authorize'), 'success');
      release();
      await resolving;
      expect((await getBooking(s.deps, bookingId)).payment.attempts).toMatchObject([
        { operation: 'authorize', status: 'failed', errorCode: 'action_expired', retryable: true },
        { operation: 'cancel_authorization', status: 'declined' },
      ]);
      const authorize = await s.db.orm.public.PaymentAttempt.where({
        bookingId,
        operation: 'authorize',
      }).first();
      expect(authorize?.requestedAt).toEqual(s.clock.now());
      expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 2, cancelled: 0 });
      expect(await s.attempts(bookingId)).toEqual([
        ['authorize', 1, 'succeeded'],
        ['cancel_authorization', 1, 'declined'],
        ['cancel_authorization', 2, 'succeeded'],
      ]);
      expect(s.port.applied('cancel_authorization')).toEqual([
        key(bookingId, 'cancel_authorization', 2),
      ]);
      const calls = s.port.calls.length;
      await resolvePendingPayments(s.deps);
      expect(s.port.calls.length).toBe(calls);
      expect(await getBooking(s.deps, bookingId)).toMatchObject({
        status: 'cancelled',
        cancellation: { code: 'hold_expired' },
        payment: { paidAmount: 0, refundedAmount: 0 },
      });
    },
  );

  it('waits for the guest at the wallet after a failed cancel and stops once they give up', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    s.port.queue('cancel_authorization', 'declined');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 15 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 2, cancelled: 1 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0 });
    expect((await getBooking(s.deps, bookingId)).payment.attempts).toMatchObject([
      { operation: 'authorize', status: 'failed', errorCode: 'action_expired', retryable: true },
      { operation: 'cancel_authorization', status: 'declined' },
    ]);
    s.port.completeAction(key(bookingId, 'authorize'), 'declined');
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 1 });
    expect((await getBooking(s.deps, bookingId)).payment.attempts).toMatchObject([
      { operation: 'authorize', status: 'failed', errorCode: 'action_expired', retryable: false },
      { operation: 'cancel_authorization', status: 'declined' },
    ]);
    expect(s.calls('retrieve')).toHaveLength(4);
    expect(s.calls('cancel_authorization')).toEqual([key(bookingId, 'cancel_authorization')]);
    await resolvePendingPayments(s.deps);
    expect(s.calls('retrieve')).toHaveLength(4);
  });

  it('answers a retry from a settled booking with no port call', async () => {
    const s = await setup({ total: 2 });
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    const calls = s.port.calls.length;
    expect(await s.place(holdId)).toMatchObject({
      outcome: 'confirmed',
      booking: { id: placed.booking.id },
    });
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'confirmed',
    });
    expect(s.port.calls.length).toBe(calls);
    const admin = await createTestAdmin();
    await cancelBooking(s.deps, { bookingId: placed.booking.id, admin, reason: 'Guest called' });
    const afterCancel = s.port.calls.length;
    expect(await s.place(holdId)).toMatchObject({ outcome: 'failed', reason: 'staff_cancelled' });
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'failed',
      reason: 'staff_cancelled',
    });
    expect(s.port.calls.length).toBe(afterCancel);
    expect(await s.db.orm.public.Booking.where({ holdId }).all()).toHaveLength(1);
  });

  it('cancels a pending booking with hold_released when its hold is given back', async () => {
    const s = await setup({ total: 2 });
    s.port.queue('authorize', 'declined', 'declined');
    const guestHold = await s.hold();
    const guestBooking = await s.place(guestHold);
    await releaseHold(s.deps, guestHold, 'guest_abandoned');
    expect(await getBooking(s.deps, guestBooking.booking.id)).toMatchObject({
      status: 'cancelled',
      cancellation: { by: 'guest', code: 'hold_released' },
    });
    expect(await s.db.orm.public.Hold.where({ id: guestHold }).first()).toMatchObject({
      status: 'released',
      releaseReason: 'guest_abandoned',
    });
    const staffHold = await s.hold();
    const staffBooking = await s.place(staffHold);
    await releaseHold(s.deps, staffHold, 'admin');
    expect((await getBooking(s.deps, staffBooking.booking.id)).cancellation).toMatchObject({
      by: 'admin',
      code: 'hold_released',
    });
    expect(await s.free()).toBe(2);
  });

  it('cancels with provider_error on a non-retryable error and resends after a retryable one', async () => {
    const s = await setup({ total: 2 });
    s.port.queue('authorize', 'error', 'retryable_error');
    const brokenHold = await s.hold();
    const broken = await s.place(brokenHold);
    expect(broken).toMatchObject({
      outcome: 'failed',
      reason: 'provider_error',
      booking: { status: 'cancelled', cancellation: { by: 'system', code: 'provider_error' } },
    });
    expect(broken.booking.payment.attempts).toMatchObject([
      { status: 'failed', errorCode: 'invalid_request', retryable: false },
    ]);
    expect((await s.db.orm.public.Hold.where({ id: brokenHold }).first())?.releaseReason).toBe(
      'payment_failed',
    );
    const flaky = await s.place(await s.hold());
    expect(flaky).toMatchObject({ outcome: 'pending', reason: 'provider_error' });
    expect(flaky.booking.payment.attempts).toMatchObject([
      { status: 'failed', errorCode: 'provider_unavailable', retryable: true },
    ]);
    expect(
      await failure(
        cancelBooking(s.deps, { bookingId: flaky.booking.id, admin: await createTestAdmin() }),
      ),
    ).toBe('PAYMENT_IN_PROGRESS');
    expect((await retryPayment(s.deps, { bookingId: flaky.booking.id })).outcome).toBe('confirmed');
    expect(
      s.calls('authorize').filter((k) => k === key(flaky.booking.id, 'authorize')),
    ).toHaveLength(2);
    expect(await s.free()).toBe(1);
  });

  it('skips capture for a payment charged on authorize', async () => {
    const s = await setup({ authorizeCaptures: true });
    const placed = await s.place(await s.hold());
    expect(placed.booking).toMatchObject({ status: 'confirmed', payment: { paidAmount: TOTAL } });
    expect(await s.attempts(placed.booking.id)).toEqual([['authorize', 1, 'succeeded']]);
    expect(s.calls('capture')).toEqual([]);
  });

  it('refunds a charged payment whose rooms were taken while it was in flight', async () => {
    const s = await setup({ authorizeCaptures: true });
    const refunds = vi.spyOn(s.port, 'refund');
    const holdId = await s.hold();
    const release = s.port.pause('authorize');
    const placing = s.place(holdId);
    await vi.waitFor(() => expect(s.calls('authorize')).toHaveLength(1));
    s.clock.advance({ minutes: 15, seconds: 1 });
    const rival = await s.hold();
    release();
    const result = await placing;
    expect(result).toMatchObject({
      outcome: 'failed',
      reason: 'inventory_lost',
      booking: { payment: { paidAmount: TOTAL, refundedAmount: TOTAL } },
    });
    expect(await s.attempts(result.booking.id)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['refund', 1, 'succeeded'],
    ]);
    expect(s.port.applied('refund')).toEqual([key(result.booking.id, 'refund')]);
    const charge = await s.db.orm.public.PaymentAttempt.where({
      bookingId: result.booking.id,
      operation: 'authorize',
    }).first();
    expect(refunds.mock.calls.map(([r]) => [r.providerReference, r.amount, r.reason])).toEqual([
      [charge?.providerReference, TOTAL, 'inventory_lost'],
    ]);
    expect(s.calls('capture')).toEqual([]);
    expect(s.calls('cancel_authorization')).toEqual([]);
    const owners = await s.db.orm.public.NightAllocation.where({ releasedAt: null }).all();
    expect(owners.map((a) => a.holdId)).toEqual([rival, rival]);
  });

  it('gives a room that expired during a paused authorize to exactly one owner', async () => {
    const s = await setup();
    const lostHold = await s.hold();
    const release = s.port.pause('authorize');
    const placing = s.place(lostHold);
    await vi.waitFor(() => expect(s.calls('authorize')).toHaveLength(1));
    s.clock.advance({ minutes: 16 });
    const rival = await s.hold();
    release();
    const lost = await placing;
    expect(lost).toMatchObject({ outcome: 'failed', reason: 'inventory_lost' });
    expect(await s.attempts(lost.booking.id)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['cancel_authorization', 1, 'succeeded'],
    ]);
    expect(s.port.applied('cancel_authorization')).toEqual([
      key(lost.booking.id, 'cancel_authorization'),
    ]);
    expect(s.calls('capture')).toEqual([]);
    const owners = await s.db.orm.public.NightAllocation.where({ releasedAt: null }).all();
    expect(owners.map((a) => [a.holdId, a.bookingId])).toEqual([
      [rival, null],
      [rival, null],
    ]);

    await releaseHold(s.deps, rival, 'guest_abandoned');
    const keptHold = await s.hold();
    const resume = s.port.pause('authorize');
    const keeping = s.place(keptHold);
    await vi.waitFor(() => expect(s.calls('authorize')).toHaveLength(2));
    s.clock.advance({ minutes: 16 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    expect(await s.free()).toBe(1);
    resume();
    const kept = await keeping;
    expect(kept.outcome).toBe('confirmed');
    const claimed = await s.db.orm.public.NightAllocation.where({ releasedAt: null }).all();
    expect(claimed.map((a) => [a.holdId, a.bookingId, a.expiresAt])).toEqual([
      [keptHold, kept.booking.id, null],
      [keptHold, kept.booking.id, null],
    ]);
    expect(await s.db.orm.public.Hold.where({ id: keptHold }).first()).toMatchObject({
      status: 'converted',
      releasedAt: null,
      releaseReason: null,
    });
    expect(await s.free()).toBe(0);
  });

  it('claims a released night again when the rival hold that took it has expired too', async () => {
    const s = await setup({ timeoutsApplied: true });
    s.port.queue('authorize', 'timeout');
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    s.clock.advance({ minutes: 16 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    const rival = await s.hold();
    s.clock.advance({ minutes: 16 });
    const late = await retryPayment(s.deps, { bookingId: placed.booking.id });
    expect(late).toMatchObject({
      outcome: 'confirmed',
      booking: { payment: { paidAmount: TOTAL } },
    });
    const owners = await s.db.orm.public.NightAllocation.where({ releasedAt: null }).all();
    expect(owners.map((a) => [a.holdId, a.bookingId])).toEqual([
      [holdId, placed.booking.id],
      [holdId, placed.booking.id],
    ]);
    expect(
      await s.db.orm.public.NightAllocation.where({ holdId: rival, releasedAt: null }).all(),
    ).toEqual([]);
    expect(s.calls('cancel_authorization')).toEqual([]);
  });

  it('keeps the rooms through the payment grace for an authorize started 10 s before expiry', async () => {
    const s = await setup();
    const start = s.clock.now().getTime();
    const holdId = await s.hold();
    s.clock.set(new Date(start + 15 * 60_000 - 10_000));
    const release = s.port.pause('authorize');
    const placing = s.place(holdId);
    await vi.waitFor(() => expect(s.calls('authorize')).toHaveLength(1));
    const graceEnd = new Date(start + 15 * 60_000 - 10_000 + 300_000);
    expect((await s.db.orm.public.Hold.where({ id: holdId }).first())?.expiresAt).toEqual(graceEnd);
    const rows = await s.db.orm.public.NightAllocation.where({ holdId }).all();
    expect(rows.map((a) => a.expiresAt)).toEqual([graceEnd, graceEnd]);
    s.clock.advance({ seconds: 20 });
    expect(await s.free()).toBe(0);
    expect(await failure(s.hold())).toBe('INVENTORY_UNAVAILABLE');
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 0 });
    s.clock.set(new Date(graceEnd.getTime() - 1));
    expect(await s.free()).toBe(0);
    release();
    expect((await placing).outcome).toBe('confirmed');
  });

  it('resends a stale in-flight authorize only after paymentAttemptStaleSeconds', async () => {
    const s = await setup();
    const authorize = s.port.authorize;
    const sent = deferred();
    s.deps.payments = {
      ...s.port,
      authorize: vi.fn(authorize).mockImplementationOnce(stopsInFlight(sent)),
    };
    const holdId = await s.hold();
    void s.place(holdId);
    await sent.promise;
    const booking = await s.booking(holdId);
    expect(await failure(retryPayment(s.deps, { bookingId: booking.id }))).toBe(
      'PAYMENT_IN_PROGRESS',
    );
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0 });
    expect(s.calls('retrieve')).toEqual([]);
    s.clock.advance({ seconds: 120 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 2, confirmed: 1 });
    expect(s.calls('retrieve')).toEqual([key(booking.id, 'authorize')]);
    expect(s.calls('authorize')).toEqual([key(booking.id, 'authorize')]);
  });

  it('lets one of two resolvers resend a stale in-flight authorize', async () => {
    const s = await setup();
    const sent = deferred();
    vi.spyOn(s.port, 'authorize').mockImplementationOnce(stopsInFlight(sent));
    const holdId = await s.hold();
    void s.place(holdId);
    await sent.promise;
    const { id: bookingId } = await s.booking(holdId);
    s.clock.advance({ seconds: 120 });
    // both resolvers read the attempt before either resends it
    const retrieve = s.port.retrieve;
    let lookups = 0;
    let bothRead = () => {};
    const read = new Promise<void>((resolve) => {
      bothRead = resolve;
    });
    vi.spyOn(s.port, 'retrieve').mockImplementation(async (request) => {
      lookups += 1;
      if (lookups === 2) bothRead();
      await read;
      return retrieve(request);
    });
    const release = s.port.pause('authorize');
    const runs = [resolvePendingPayments(s.deps), resolvePendingPayments(s.deps)];
    await Promise.race(runs);
    release();
    const tallies = await Promise.all(runs);
    expect(tallies.map((t) => t.confirmed).sort()).toEqual([0, 1]);
    expect(s.calls('authorize')).toEqual([key(bookingId, 'authorize')]);
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['capture', 1, 'succeeded'],
    ]);
  });

  it('settles only the named booking, and at most limit attempts, oldest first', async () => {
    const s = await setup({ total: 3 });
    s.port.queue('authorize', 'timeout', 'timeout', 'timeout');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push((await s.place(await s.hold())).booking.id);
      s.clock.advance({ seconds: 1 });
    }
    const [first = '', second = '', third = ''] = ids;
    expect(await resolvePendingPayments(s.deps, { bookingId: second })).toMatchObject({
      confirmed: 1,
    });
    expect(s.calls('retrieve')).toEqual([key(second, 'authorize')]);
    expect(await resolvePendingPayments(s.deps, { limit: 1 })).toMatchObject({ confirmed: 1 });
    expect(s.calls('retrieve')).toEqual([key(second, 'authorize'), key(first, 'authorize')]);
    expect((await getBooking(s.deps, third)).status).toBe('pending');
  });

  it('keeps the rooms for a payment that keeps failing only until its paymentDeadline', async () => {
    for (const outcome of ['timeout', 'retryable_error'] as const) {
      const s = await setup();
      s.port.queue('authorize', ...Array.from({ length: 400 }, () => outcome));
      const placed = await s.place(await s.hold());
      const bookingId = placed.booking.id;
      // Placed at FIXED_NOW: holdMinutes (15) and paymentGraceSeconds (300) after it.
      const paymentDeadline = (await s.booking(placed.booking.holdId)).paymentDeadline as Date;
      expect(paymentDeadline).toEqual(new Date(new Date(FIXED_NOW).getTime() + 20 * 60_000));
      // A resolver every minute, more often than the grace, as a site's cron may run.
      for (let minute = 1; minute <= 60; minute++) {
        s.clock.advance({ minutes: 1 });
        await sweepExpiredHolds(s.deps);
        await resolvePendingPayments(s.deps);
        const view = await getBooking(s.deps, bookingId);
        if (view.status === 'pending') {
          const expiresAt = view.holdExpiresAt?.getTime() ?? 0;
          expect(expiresAt, outcome).toBeLessThanOrEqual(paymentDeadline.getTime());
          // Each resend keeps the rooms as long as it may stay in flight (paymentAttemptStaleSeconds).
          expect(expiresAt - s.clock.now().getTime(), outcome).toBeGreaterThanOrEqual(120_000);
        }
      }
      expect(await getBooking(s.deps, bookingId), outcome).toMatchObject({
        status: 'cancelled',
        cancellation: { by: 'system', code: 'hold_expired' },
      });
      expect(await s.free()).toBe(1);
      // The first send and one resend a minute while two minutes are left before the deadline.
      expect(s.calls('authorize').length, outcome).toBe(19);
      expect(await s.attempts(bookingId)).toEqual([['authorize', 1, 'failed']]);
      expect(await releaseHold(s.deps, placed.booking.holdId, 'admin').catch(codeOf)).toBe(
        'HOLD_NOT_ACTIVE',
      );
    }
  });

  it('cancels a declined booking near its paymentDeadline instead of starting another attempt', async () => {
    // The deadline is 20 minutes after placing; an attempt may stay in flight 120 seconds.
    for (const [secondsLeft, sent] of [
      [120, true],
      [119, false],
    ] as const) {
      const s = await setup();
      s.port.queue('authorize', 'declined');
      const bookingId = (await s.place(await s.hold())).booking.id;
      s.clock.advance({ seconds: 20 * 60 - secondsLeft });
      const payment = { method: 'card' as const, token: 'tok_late' };
      expect(await retryPayment(s.deps, { bookingId, payment })).toMatchObject(
        sent ? { outcome: 'confirmed' } : { outcome: 'failed', reason: 'hold_expired' },
      );
      expect(s.calls('authorize')).toHaveLength(sent ? 2 : 1);
      expect(await s.free()).toBe(sent ? 0 : 1);
    }
  });

  it('answers a decline with payBefore, the last moment a new attempt is still sent', async () => {
    const deadline = new Date(FIXED_NOW).getTime() + 20 * 60_000;
    for (const [late, sent] of [
      [0, true],
      [1, false],
    ] as const) {
      const s = await setup();
      s.port.queue('authorize', 'declined', 'declined');
      const placed = await s.place(await s.hold());
      const bookingId = placed.booking.id;
      expect(placed).toMatchObject({
        outcome: 'declined',
        holdExpiresAt: new Date(new Date(FIXED_NOW).getTime() + 15 * 60_000),
        payBefore: new Date(new Date(FIXED_NOW).getTime() + 15 * 60_000),
      });
      s.clock.advance({ minutes: 16 });
      const declined = await retryPayment(s.deps, {
        bookingId,
        payment: { method: 'card', token: 'tok_2' },
      });
      // The send kept the hold to the paymentDeadline; the decline ends it where a send still has
      // paymentAttemptStaleSeconds.
      const payBefore = new Date(deadline - 120_000);
      expect(declined).toMatchObject({ outcome: 'declined', holdExpiresAt: payBefore, payBefore });
      s.clock.advance({ seconds: (payBefore.getTime() - s.clock.now().getTime()) / 1000 + late });
      const payment = { method: 'card' as const, token: 'tok_3' };
      expect(await retryPayment(s.deps, { bookingId, payment })).toMatchObject(
        sent ? { outcome: 'confirmed' } : { outcome: 'failed', reason: 'hold_expired' },
      );
      expect(s.calls('authorize')).toHaveLength(sent ? 3 : 2);
    }
  });

  it('puts the rooms of a late declined retry back on sale at payBefore', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined', 'declined');
    const { id: bookingId, holdId } = (await s.place(await s.hold())).booking;
    const payBefore = new Date(new Date(FIXED_NOW).getTime() + 20 * 60_000 - 120_000);
    s.clock.advance({ minutes: 16 });
    const card = (token: string) => ({ method: 'card' as const, token });
    expect(await retryPayment(s.deps, { bookingId, payment: card('tok_2') })).toMatchObject({
      outcome: 'declined',
      holdExpiresAt: payBefore,
      payBefore,
    });
    const hold = await s.db.orm.public.Hold.where({ id: holdId }).select('expiresAt').first();
    const rows = await s.db.orm.public.NightAllocation.where({ holdId }).select('expiresAt').all();
    expect(hold?.expiresAt).toEqual(payBefore);
    expect(rows.map((row) => row.expiresAt)).toEqual([payBefore, payBefore]);
    s.clock.advance({ seconds: (payBefore.getTime() - s.clock.now().getTime()) / 1000 - 1 });
    expect(await s.free()).toBe(0);
    s.clock.advance({ seconds: 1 });
    expect(await s.free()).toBe(1);
    // Another guest takes the last room at once; the declined guest's next try finds it gone.
    const other = await s.hold();
    expect(await retryPayment(s.deps, { bookingId, payment: card('tok_3') })).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
    });
    expect(s.calls('authorize')).toHaveLength(2);
    expect(await getHold(s.deps, other)).toMatchObject({ status: 'active' });
    expect(await s.free()).toBe(0);
  });

  it('ends the hold at payBefore for a decline that arrives after it', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined', 'declined');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    const payBefore = new Date(new Date(FIXED_NOW).getTime() + 20 * 60_000 - 120_000);
    // Sent 30 seconds before payBefore, the call answers 60 seconds later.
    s.clock.advance({ seconds: 20 * 60 - 150 });
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementationOnce(async (request) => {
      s.clock.advance({ seconds: 60 });
      return authorize(request);
    });
    const declined = await retryPayment(s.deps, {
      bookingId,
      payment: { method: 'card', token: 'tok_2' },
    });
    expect(declined).toMatchObject({ outcome: 'declined', holdExpiresAt: payBefore, payBefore });
    expect(await s.free()).toBe(1);
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    expect(await getBooking(s.deps, bookingId)).toMatchObject({
      status: 'cancelled',
      cancellation: { by: 'system', code: 'hold_expired' },
    });
  });

  it('ends the hold at payBefore when the resolver finds the decline', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 16 });
    const sent = deferred();
    vi.spyOn(s.port, 'authorize').mockImplementationOnce(stopsInFlight(sent));
    void retryPayment(s.deps, { bookingId, payment: { method: 'card', token: 'tok_2' } });
    await sent.promise;
    s.clock.advance({ seconds: 90 });
    expect(await s.free()).toBe(0);
    s.clock.advance({ seconds: 30 });
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce(DECLINED);
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 1, cancelled: 0 });
    const payBefore = new Date(new Date(FIXED_NOW).getTime() + 20 * 60_000 - 120_000);
    expect(await retryPayment(s.deps, { bookingId })).toMatchObject({
      outcome: 'declined',
      holdExpiresAt: payBefore,
      payBefore,
    });
    expect(await s.free()).toBe(1);
  });

  it('ends a declined hold after a writer on its days lets go of them', async () => {
    const s = await setup();
    const { url } = database();
    s.port.queue('authorize', 'declined', 'declined');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 16 });
    const sent = deferred();
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementationOnce(async (request) => {
      sent.resolve();
      return authorize(request);
    });
    const release = s.port.pause('authorize');
    const retry = retryPayment(s.deps, { bookingId, payment: { method: 'card', token: 'tok_2' } });
    await sent.promise;
    // In flight past payBefore: the rooms stay out of sale until the call answers.
    s.clock.advance({ minutes: 3 });
    expect(await failure(s.hold())).toBe('INVENTORY_UNAVAILABLE');
    const locked = deferred();
    const unlock = deferred();
    const writer = s.db.transaction(async (tx) => {
      await tx.orm.public.InventoryDay.where({ roomTypeId: s.roomTypeId }).forNoKeyUpdate().all();
      locked.resolve();
      await unlock.promise;
    });
    await locked.promise;
    try {
      release();
      // The decline's transaction holds the Hold row and waits for the days, as the lock order says.
      await waitForLockWaiters(url, 1);
      expect(await s.free()).toBe(0);
    } finally {
      unlock.resolve();
      await writer;
    }
    const payBefore = new Date(new Date(FIXED_NOW).getTime() + 20 * 60_000 - 120_000);
    expect(await retry).toMatchObject({ outcome: 'declined', holdExpiresAt: payBefore, payBefore });
    expect(await s.free()).toBe(1);
    expect(await getHold(s.deps, await s.hold())).toMatchObject({ status: 'active' });
  });

  it('lets a declined hold end and another guest hold its room at the same time', async () => {
    for (let round = 0; round < 5; round++) {
      const s = await setup();
      s.port.queue('authorize', 'declined', 'declined');
      const placed = await s.place(await s.hold());
      const bookingId = placed.booking.id;
      s.clock.advance({ minutes: 16 });
      const sent = deferred();
      const authorize = s.port.authorize;
      vi.spyOn(s.port, 'authorize').mockImplementationOnce(async (request) => {
        sent.resolve();
        return authorize(request);
      });
      const release = s.port.pause('authorize');
      const retry = retryPayment(s.deps, {
        bookingId,
        payment: { method: 'card', token: 'tok_2' },
      });
      await sent.promise;
      s.clock.advance({ minutes: 3 });
      release();
      const [answer, other] = await Promise.all([retry, s.hold().then(() => 'held', codeOf)]);
      expect(answer).toMatchObject({ outcome: 'declined' });
      expect(['held', 'INVENTORY_UNAVAILABLE']).toContain(other);
      if (other !== 'held') await s.hold();
      expect(await s.free()).toBe(0);
      expect(await findInventoryDrift(s.db)).toEqual([]);
    }
  });

  it('undoes a late success on a declined booking whose rooms went to another guest', async () => {
    const s = await setup({ timeoutsApplied: true });
    s.port.queue('authorize', 'declined', 'declined', 'timeout');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    const deadline = new Date(new Date(FIXED_NOW).getTime() + 20 * 60_000);
    s.clock.advance({ minutes: 16 });
    const card = (token: string) => ({ method: 'card' as const, token });
    await retryPayment(s.deps, { bookingId, payment: card('tok_2') });
    s.clock.advance({ minutes: 2 });
    // At payBefore the next try is still sent, and keeps the rooms to the deadline while unsettled.
    expect(await retryPayment(s.deps, { bookingId, payment: card('tok_3') })).toMatchObject({
      outcome: 'pending',
      reason: 'timeout',
      holdExpiresAt: deadline,
    });
    s.clock.advance({ seconds: 121 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    await s.hold();
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ confirmed: 0, cancelled: 1 });
    expect(await getBooking(s.deps, bookingId)).toMatchObject({
      status: 'cancelled',
      cancellation: { code: 'inventory_lost' },
    });
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'declined'],
      ['authorize', 2, 'declined'],
      ['authorize', 3, 'succeeded'],
      ['cancel_authorization', 1, 'succeeded'],
    ]);
    expect(s.calls('authorize')).toEqual([1, 2, 3].map((no) => key(bookingId, 'authorize', no)));
    expect(s.port.applied('authorize')).toEqual([key(bookingId, 'authorize', 3)]);
    expect(s.calls('refund')).toEqual([]);
    expect(await s.free()).toBe(0);
  });

  it('ends an unsettled payment whose hold lost its rooms, answering failed each time', async () => {
    const s = await setup();
    s.port.queue('authorize', 'timeout');
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    s.clock.advance({ minutes: 16 });
    await s.hold();
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
    });
    const view = await getBooking(s.deps, placed.booking.id);
    expect(view).toMatchObject({ status: 'cancelled', cancellation: { code: 'hold_expired' } });
    expect(view.payment.attempts).toMatchObject([
      { status: 'failed', errorCode: 'hold_expired', retryable: false },
    ]);
    expect(s.calls('authorize')).toHaveLength(1);
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
    });
  });

  it('keeps a payment the provider may have taken unsettled when its rooms are gone, then refunds it', async () => {
    const s = await setup({ timeoutsApplied: true, authorizeCaptures: true });
    s.port.queue('authorize', 'timeout');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 16 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce(TIMED_OUT);
    expect(await retryPayment(s.deps, { bookingId })).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
    });
    expect(await getBooking(s.deps, bookingId)).toMatchObject({
      status: 'cancelled',
      cancellation: { by: 'system', code: 'hold_expired' },
    });
    expect(await s.attempts(bookingId)).toEqual([['authorize', 1, 'timed_out']]);
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 2, refunded: 1 });
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['refund', 1, 'succeeded'],
    ]);
    expect(await getBooking(s.deps, bookingId)).toMatchObject({
      status: 'cancelled',
      payment: { paidAmount: TOTAL, refundedAmount: TOTAL },
    });
    expect(s.port.applied('refund')).toEqual([key(bookingId, 'refund')]);
    const calls = s.port.calls.length;
    await resolvePendingPayments(s.deps);
    expect(s.port.calls.length).toBe(calls);
    expect(s.calls('authorize')).toHaveLength(1);
  });

  it('ends that payment once the provider shows it never saw it', async () => {
    const s = await setup();
    s.port.queue('authorize', 'timeout');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    s.clock.advance({ minutes: 16 });
    await sweepExpiredHolds(s.deps);
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce(TIMED_OUT);
    expect((await retryPayment(s.deps, { bookingId })).outcome).toBe('failed');
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 1, cancelled: 0 });
    expect((await getBooking(s.deps, bookingId)).payment.attempts).toMatchObject([
      { status: 'failed', errorCode: 'hold_expired', retryable: false },
    ]);
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0 });
    expect(s.calls('retrieve')).toEqual([key(bookingId, 'authorize')]);
    expect(s.calls('authorize')).toHaveLength(1);
  });

  it('starts a new attempt after a decline only while the hold keeps its rooms', async () => {
    const s = await setup({ total: 2 });
    s.port.queue('authorize', 'declined');
    const revived = await s.place(await s.hold());
    s.clock.advance({ minutes: 16 });
    const again = { method: 'card' as const, token: 'tok_again' };
    expect(
      (await retryPayment(s.deps, { bookingId: revived.booking.id, payment: again })).outcome,
    ).toBe('confirmed');

    s.port.queue('authorize', 'declined');
    const lostHold = await s.hold({ stay: stayOf('2028-03-02', '2028-03-03') });
    const lost = await s.place(lostHold);
    s.clock.advance({ minutes: 16 });
    await s.hold({ stay: stayOf('2028-03-02', '2028-03-03') });
    await s.hold({ stay: stayOf('2028-03-02', '2028-03-03') });
    expect(
      await retryPayment(s.deps, { bookingId: lost.booking.id, payment: again }),
    ).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
      booking: { status: 'cancelled' },
    });
    expect(s.calls('authorize')).toHaveLength(3);
  });

  it('cancels with hold_expired a decline that arrives after the sweep released the hold', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined');
    const holdId = await s.hold();
    const release = s.port.pause('authorize');
    const placing = s.place(holdId);
    await vi.waitFor(() => expect(s.calls('authorize')).toHaveLength(1));
    s.clock.advance({ minutes: 16 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    release();
    expect(await placing).toMatchObject({
      outcome: 'failed',
      reason: 'hold_expired',
      booking: { status: 'cancelled', payment: { declines: 1 } },
    });
    expect(await s.free()).toBe(1);
  });

  it('cancels a declined booking whose hold expired when the sweep runs', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined');
    const placed = await s.place(await s.hold());
    s.clock.advance({ minutes: 15 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
    expect(await getBooking(s.deps, placed.booking.id)).toMatchObject({
      status: 'cancelled',
      cancellation: { by: 'system', code: 'hold_expired' },
    });
  });

  it('refuses a moved price, an expired or released hold, unaccepted terms and a bad payment', async () => {
    const s = await setup({ total: 3 });
    const holdId = await s.hold({ clientKey: 'c'.repeat(64) });
    expect(await failure(s.place(holdId, { acceptTerms: false }))).toBe('VALIDATION_FAILED');
    expect(await failure(s.place(holdId, { payment: { method: 'gift_card' as 'card' } }))).toBe(
      'VALIDATION_FAILED',
    );
    for (const token of ['tok\u0000x', 'tok\ud83dx', '😀'.repeat(2049)]) {
      await expect(s.place(holdId, { payment: { method: 'card', token } })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: 'payment.token', code: 'VALIDATION_FAILED' }] },
      });
    }
    expect(await failure(s.place(holdId, { guest: guestInput({ givenName: '' }) }))).toBe(
      'VALIDATION_FAILED',
    );
    expect(await getHold(s.deps, holdId)).toMatchObject({ priceChanged: false });
    await s.db.orm.public.RatePlan.where({ id: s.ratePlanId }).updateAndCount({
      nightlyRate: 31_000,
    });
    expect(await getHold(s.deps, holdId)).toMatchObject({
      status: 'active',
      quote: { total: TOTAL + 2_200 },
      priceChanged: true,
    });
    expect(await s.free()).toBe(2);
    const moved = {
      code: 'PRICE_CHANGED',
      details: { quotedTotal: TOTAL, total: TOTAL + 2_200 },
    };
    await expect(s.place(holdId)).rejects.toMatchObject(moved);
    expect(await s.db.orm.public.Hold.where({ id: holdId }).first()).toMatchObject({
      status: 'released',
      releaseReason: 'price_changed',
      clientKey: null,
    });
    expect(await s.free()).toBe(3);
    await expect(s.place(holdId)).rejects.toMatchObject(moved);
    await s.db.orm.public.RatePlan.where({ id: s.ratePlanId }).updateAndCount({
      nightlyRate: 30_000,
    });
    const released = await s.hold();
    await releaseHold(s.deps, released, 'guest_abandoned');
    expect(await failure(s.place(released))).toBe('HOLD_NOT_ACTIVE');
    const expiring = await s.hold();
    s.clock.advance({ minutes: 15 });
    expect(await failure(s.place(expiring))).toBe('HOLD_EXPIRED');
    expect(await failure(s.place('00000000-0000-4000-8000-000000000000'))).toBe('HOLD_NOT_FOUND');
    expect(
      await s.db.orm.public.Booking.where({ propertyId: s.fixture.property.id }).all(),
    ).toEqual([]);
    expect(s.port.calls).toEqual([]);
  });

  it('refuses a price that fell, or a currency that changed, since the hold, and releases it', async () => {
    const s = await setup({ total: 2 });
    const fell = await s.hold();
    await s.db.orm.public.RatePlan.where({ id: s.ratePlanId }).updateAndCount({
      nightlyRate: 29_000,
    });
    expect(await getHold(s.deps, fell)).toMatchObject({ priceChanged: true });
    await expect(s.place(fell)).rejects.toMatchObject({
      code: 'PRICE_CHANGED',
      details: { quotedTotal: TOTAL, quotedCurrency: 'USD', total: TOTAL - 2_200, currency: 'USD' },
    });
    expect(await s.db.orm.public.Hold.where({ id: fell }).first()).toMatchObject({
      status: 'released',
      releaseReason: 'price_changed',
    });
    await s.db.orm.public.RatePlan.where({ id: s.ratePlanId }).updateAndCount({
      nightlyRate: 30_000,
    });
    const currencyHold = await s.hold();
    // The same number in another currency is another price.
    await s.db.orm.public.Property.where({ id: s.fixture.property.id }).updateFirst({
      currency: 'CAD',
    });
    expect(await getHold(s.deps, currencyHold)).toMatchObject({ priceChanged: true });
    await expect(s.place(currencyHold)).rejects.toMatchObject({
      code: 'PRICE_CHANGED',
      details: { quotedTotal: TOTAL, quotedCurrency: 'USD', total: TOTAL, currency: 'CAD' },
    });
    expect(await s.free()).toBe(2);
    expect(s.port.calls).toEqual([]);
  });

  it('books a hold made before holds kept their quote currency', async () => {
    const s = await setup();
    const holdId = await s.hold();
    await s.db.orm.public.Hold.where({ id: holdId }).updateAndCount({ quotedCurrency: null });
    expect(await getHold(s.deps, holdId)).toMatchObject({ priceChanged: false });
    expect(await s.place(holdId)).toMatchObject({ outcome: 'confirmed' });
  });

  it('shows a booked hold with the quote and policy stored on its booking', async () => {
    const s = await setup();
    const holdId = await s.hold();
    const placed = await s.place(holdId);
    await s.db.orm.public.RatePlan.where({ id: s.ratePlanId }).updateAndCount({
      nightlyRate: 50_000,
    });
    const shown = await getHold(s.deps, holdId);
    expect(shown).toMatchObject({
      status: 'converted',
      quote: { total: TOTAL },
      priceChanged: false,
    });
    expect(shown.quote).toEqual(placed.booking.quote);
    expect(shown.policy).toEqual(placed.booking.policy.snapshot);
  });

  it('draws the reference again when it collides', async () => {
    const s = await setup({ total: 2 });
    const first = await s.place(await s.hold());
    const generate = vi.mocked(generateBookingReference);
    generate.mockClear();
    generate.mockReturnValueOnce(first.booking.reference);
    const second = await s.place(await s.hold());
    expect(second.outcome).toBe('confirmed');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(second.booking.reference).not.toBe(first.booking.reference);
  });

  it('refuses a new attempt on an expired hold whose night a rival is taking at that moment', async () => {
    const s = await setup();
    const { url } = database();
    s.port.queue('authorize', 'declined');
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ minutes: 16 });
    // The rival's hold insert waits on this lock (its foreign key) after it took the night.
    const locked = deferred();
    const release = deferred();
    const blocker = s.db.transaction(async (tx) => {
      await tx.orm.public.RatePlan.where({ id: s.nonRefundablePlanId }).forUpdate().first();
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const rival = s.hold({ ratePlanId: s.nonRefundablePlanId });
    await waitForLockWaiters(url, 1);
    const payment = { method: 'card' as const, token: 'tok_again' };
    const retry = retryPayment(s.deps, { bookingId, payment });
    await waitForLockWaiters(url, 2);
    release.resolve();
    await blocker;
    await rival;
    expect(await retry).toMatchObject({ outcome: 'failed', reason: 'hold_expired' });
    expect(s.calls('authorize')).toHaveLength(1);
  });

  it('books the policy the guest reviewed on the hold, whatever the plan says later', async () => {
    const s = await setup();
    const holdId = await s.hold();
    const reviewed = (await getHold(s.deps, holdId)).policy;
    const orm = s.db.orm.public;
    const later = [{ hoursBeforeCheckIn: 168, chargeBasisPoints: 0 }];
    await orm.CancellationPolicy.where({ id: s.fixture.policy.id }).updateAndCount({
      rules: later,
    });
    await orm.Property.where({ id: s.fixture.property.id }).updateAndCount({
      checkInTime: '22:00',
    });
    expect((await getHold(s.deps, holdId)).policy).toEqual(reviewed);
    const placed = await s.place(holdId);
    expect(placed.booking.policy).toEqual({
      text: renderPolicyText(reviewed, 'ko', i18nFor(s.deps.settings)),
      locale: 'ko',
      snapshot: reviewed,
    });
    expect(placed.booking.checkInAt).toEqual(new Date(reviewed.checkInAt));
    const older = await s.hold({ stay: stayOf('2028-03-02', '2028-03-03') });
    await orm.Hold.where({ id: older }).updateAndCount({ policySnapshot: null });
    expect((await getHold(s.deps, older)).policy).toMatchObject({
      rules: later,
      checkInTime: '22:00',
    });
  });

  it('never takes a failed lookup as the answer, so a charge that went through confirms', async () => {
    const s = await setup({ timeoutsApplied: true, authorizeCaptures: true });
    s.port.queue('authorize', 'timeout');
    const bookingId = (await s.place(await s.hold())).booking.id;
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce(LOOKUP_FAILED);
    expect(await retryPayment(s.deps, { bookingId })).toMatchObject({
      outcome: 'confirmed',
      booking: { payment: { paidAmount: TOTAL, refundedAmount: 0 } },
    });
    expect(s.calls('authorize')).toEqual([
      key(bookingId, 'authorize'),
      key(bookingId, 'authorize'),
    ]);
    expect(s.port.applied('authorize')).toEqual([key(bookingId, 'authorize')]);
    expect(s.port.applied('refund')).toEqual([]);
  });

  it('resends a capture whose lookup failed instead of ending it', async () => {
    const s = await setup({ timeoutsApplied: true });
    s.port.queue('capture', 'timeout');
    const bookingId = (await s.place(await s.hold())).booking.id;
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce({ ...LOOKUP_FAILED, operation: 'capture' });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ captured: 1, failed: 0 });
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['capture', 1, 'succeeded'],
    ]);
    expect((await getBooking(s.deps, bookingId)).payment.paidAmount).toBe(TOTAL);
    expect(s.port.applied('capture')).toEqual([key(bookingId, 'capture')]);
  });

  it('keeps payment tokens only while the booking is pending', async () => {
    const s = await setup({ total: 2 });
    const tokens = async (bookingId: string) =>
      (await s.db.orm.public.PaymentAttempt.where({ bookingId, operation: 'authorize' }).all())
        .sort((a, b) => a.attemptNo - b.attemptNo)
        .map((a) => a.paymentToken);
    s.port.queue('authorize', 'declined');
    const confirmed = await s.place(await s.hold(), {
      payment: { method: 'card', token: 'tok_1' },
    });
    const bookingId = confirmed.booking.id;
    expect(await tokens(bookingId)).toEqual(['tok_1']);
    const payment = { method: 'card' as const, token: 'tok_2' };
    expect((await retryPayment(s.deps, { bookingId, payment })).outcome).toBe('confirmed');
    expect(await tokens(bookingId)).toEqual([null, null]);
    const holdId = await s.hold();
    s.port.queue('authorize', 'declined');
    const declined = await s.place(holdId, { payment: { method: 'card', token: 'tok_3' } });
    expect(await tokens(declined.booking.id)).toEqual(['tok_3']);
    await releaseHold(s.deps, holdId, 'guest_abandoned');
    expect(await tokens(declined.booking.id)).toEqual([null]);
  });

  it('resends an attempt with every field it was first sent with but the client IP', async () => {
    const s = await setup();
    s.port.queue('authorize', 'timeout', 'timeout');
    const sent: AuthorizeRequest[] = [];
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementation((request) => {
      sent.push(request);
      return authorize(request);
    });
    const bookingId = (await s.place(await s.hold())).booking.id;
    // The property is renamed and the site's default language changes between sends.
    await s.db.orm.public.Property.where({ id: s.fixture.property.id }).updateFirst({
      name: { en: 'Renamed', ja: '改名' },
    });
    s.deps.settings = resolveSettings({
      ...TEST_SETTINGS,
      i18n: { ...TEST_SETTINGS.i18n, defaultLocale: 'ja' },
    });
    const other = { method: 'qr_wallet' as const, token: 'tok_other' };
    await retryPayment(s.deps, { bookingId, payment: other, clientIp: '198.51.100.7' });
    expect((await resolvePendingPayments(s.deps)).confirmed).toBe(1);
    const [firstSend, ...resends] = sent;
    expect(firstSend).toMatchObject({
      method: 'card',
      paymentToken: 'tok_test',
      description: `Test Property ${n}, 2028-02-28 – 2028-03-01`,
    });
    const withoutIp = (request: AuthorizeRequest | undefined) => ({
      ...request,
      customer: { ...request?.customer, ip: undefined },
    });
    expect(resends.map(withoutIp)).toEqual([withoutIp(firstSend), withoutIp(firstSend)]);
    expect(sent.map((request) => request.customer.ip)).toEqual([
      '203.0.113.9',
      '198.51.100.7',
      null,
    ]);
    expect(s.calls('authorize')).toEqual([1, 1, 1].map((no) => key(bookingId, 'authorize', no)));
  });

  it("describes the payment in the site's words, in the default locale without them", async () => {
    const s = await setup({
      settings: {
        i18n: { ...TEST_SETTINGS.i18n, defaultLocale: 'ja' },
        paymentDescription: ({ reference, propertyName, checkIn }) =>
          `${reference} ${propertyName.en} ${checkIn}`,
      },
    });
    const descriptions: string[] = [];
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementation((request) => {
      descriptions.push(request.description);
      return authorize(request);
    });
    const placed = await s.place(await s.hold());
    expect(descriptions).toEqual([`${placed.booking.reference} Test Property ${n} 2028-02-28`]);
    const plain = await setup({
      settings: { i18n: { ...TEST_SETTINGS.i18n, defaultLocale: 'ja' } },
    });
    await plain.db.orm.public.Property.where({ id: plain.fixture.property.id }).updateFirst({
      name: { en: 'Example Stay', ja: '見本の宿' },
    });
    const booked = await plain.place(await plain.hold());
    expect((await plain.booking(booked.booking.holdId)).paymentDescription).toBe(
      '見本の宿, 2028-02-28 – 2028-03-01',
    );
  });

  it('answers a resent request or an empty retry after a decline from the booking', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined', 'declined');
    const holdId = await s.hold();
    const first = await s.place(holdId);
    expect(first).toMatchObject({ outcome: 'declined', attemptsLeft: 2 });
    const bookingId = first.booking.id;
    const declinedOnce = { outcome: 'declined', attemptsLeft: 2 };
    expect(await s.place(holdId)).toMatchObject(declinedOnce);
    const other = { method: 'card' as const, token: 'tok_other' };
    expect(await s.place(holdId, { payment: other })).toMatchObject(declinedOnce);
    expect(await retryPayment(s.deps, { bookingId })).toMatchObject(declinedOnce);
    const resent = { method: 'card' as const, token: 'tok_test' };
    expect(await retryPayment(s.deps, { bookingId, payment: resent })).toMatchObject(declinedOnce);
    expect(s.calls('authorize')).toEqual([key(bookingId, 'authorize')]);
    const fresh = { bookingId, payment: { method: 'card' as const, token: 'tok_fresh' } };
    const declinedTwice = { outcome: 'declined', attemptsLeft: 1 };
    expect(await retryPayment(s.deps, fresh)).toMatchObject(declinedTwice);
    expect(await retryPayment(s.deps, fresh)).toMatchObject(declinedTwice);
    expect(s.calls('authorize')).toEqual([1, 2].map((n) => key(bookingId, 'authorize', n)));
  });

  it('starts no attempt for a retry judged on a decline that another retry has followed', async () => {
    const s = await setup();
    const { url } = database();
    s.port.queue('authorize', 'declined');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    // A double submit: the first request holds the booking's lock, and its attempt 2 is declined,
    // while the second, which read attempt 1, waits for the lock.
    const locked = deferred();
    const release = deferred();
    const first = s.db.transaction(async (tx) => {
      await tx.orm.public.Hold.where({ id: placed.booking.holdId }).forNoKeyUpdate().first();
      locked.resolve();
      await release.promise;
      await tx.orm.public.PaymentAttempt.create({
        bookingId,
        operation: 'authorize',
        attemptNo: 2,
        method: 'card',
        status: 'declined',
        amount: TOTAL,
        currency: 'USD',
        idempotencyKey: key(bookingId, 'authorize', 2),
        paymentToken: 'tok_B',
        declineCode: 'card_declined',
        requestedAt: s.clock.now(),
        completedAt: s.clock.now(),
      });
    });
    await locked.promise;
    const second = retryPayment(s.deps, { bookingId, payment: { method: 'card', token: 'tok_B' } });
    await waitForLockWaiters(url, 1);
    release.resolve();
    await first;
    expect(await second).toMatchObject({ outcome: 'declined', attemptsLeft: 1 });
    expect(s.calls('authorize')).toEqual([key(bookingId, 'authorize')]);
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'declined'],
      ['authorize', 2, 'declined'],
    ]);
  });

  it('sends one authorize for two retries after a decline, even with a wallet that charges at once', async () => {
    const s = await setup({ authorizeCaptures: true });
    const { url } = database();
    s.port.queue('authorize', 'declined');
    const placed = await s.place(await s.hold());
    const bookingId = placed.booking.id;
    // Both retries read the decline before either takes the booking's lock.
    const locked = deferred();
    const release = deferred();
    const blocker = s.db.transaction(async (tx) => {
      await tx.orm.public.Hold.where({ id: placed.booking.holdId }).forNoKeyUpdate().first();
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const retries = [
      retryPayment(s.deps, { bookingId, payment: { method: 'card', token: 'tok_B' } }),
      retryPayment(s.deps, { bookingId, payment: { method: 'card', token: 'tok_C' } }),
    ];
    await waitForLockWaiters(url, 2);
    release.resolve();
    await blocker;
    const outcomes = await Promise.all(
      retries.map((retry) => retry.then((result) => result.outcome, codeOf)),
    );
    expect(outcomes).toContain('confirmed');
    expect(outcomes.filter((outcome) => outcome !== 'confirmed')).not.toContain('declined');
    expect(s.calls('authorize')).toEqual([1, 2].map((no) => key(bookingId, 'authorize', no)));
    expect(s.port.applied('authorize')).toEqual([key(bookingId, 'authorize', 2)]);
    expect(s.calls('refund')).toEqual([]);
  });

  it('starts a new attempt for a retry without a token after a decline without one', async () => {
    const s = await setup();
    s.port.queue('authorize', 'declined');
    const wallet = { method: 'qr_wallet' as const, token: null };
    const bookingId = (await s.place(await s.hold(), { payment: wallet })).booking.id;
    expect(
      await retryPayment(s.deps, { bookingId, payment: { method: 'qr_wallet' } }),
    ).toMatchObject({ outcome: 'confirmed' });
    expect(s.calls('authorize')).toEqual([1, 2].map((no) => key(bookingId, 'authorize', no)));
  });

  it('undoes an authorize the provider reports for another amount or currency', async () => {
    const cases = [
      { reported: { amount: TOTAL * 100 }, held: TOTAL * 100 },
      { reported: { currency: 'EUR' }, held: TOTAL },
    ];
    for (const { reported, held } of cases) {
      const s = await setup();
      const authorize = s.port.authorize;
      vi.spyOn(s.port, 'authorize').mockImplementation(async (request) => {
        const result = await authorize(request);
        return result.outcome === 'success' ? { ...result, ...reported } : result;
      });
      const placed = await s.place(await s.hold());
      expect(placed).toMatchObject({ outcome: 'failed', reason: 'provider_error' });
      const view = await getBooking(s.deps, placed.booking.id);
      expect(view.payment).toMatchObject({ paidAmount: 0, refundedAmount: 0 });
      expect(view.payment.attempts).toMatchObject([
        { operation: 'authorize', status: 'succeeded', errorCode: 'amount_mismatch' },
        { operation: 'cancel_authorization', status: 'succeeded', amount: held },
      ]);
      expect(s.calls('capture')).toEqual([]);
      expect(await s.free()).toBe(1);
      expect(await payloads(s.db, placed.booking.id)).toEqual([]);
      const { items } = await listBookingsForAdmin(s.deps, await createTestAdmin(), {});
      expect(items.find((item) => item.id === placed.booking.id)?.paymentAttention).toBe(true);
    }
    // The same currency in lower case is the same currency.
    const s = await setup();
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementation(async (request) => {
      const result = await authorize(request);
      return result.outcome === 'success' ? { ...result, currency: 'usd' } : result;
    });
    expect(await s.place(await s.hold())).toMatchObject({ outcome: 'confirmed' });
  });

  it('refunds what a charge-on-authorize reports taking when that is another amount, and flags it', async () => {
    const admin = await createTestAdmin();
    const cases = [
      // A unit bug that sends a hundred times the amount: the provider takes and reports that.
      { sent: TOTAL * 100, reported: {}, refund: TOTAL * 100 },
      { sent: TOTAL, reported: { amount: TOTAL - 1 }, refund: TOTAL - 1 },
      // Not an amount in the booking's minor units: the request's is refunded.
      { sent: TOTAL, reported: { amount: TOTAL + 0.5 }, refund: TOTAL },
      { sent: TOTAL, reported: { amount: 600, currency: 'EUR' }, refund: TOTAL },
    ];
    for (const { sent, reported, refund } of cases) {
      const s = await setup({ authorizeCaptures: true });
      const authorize = s.port.authorize;
      vi.spyOn(s.port, 'authorize').mockImplementation(async (request) => {
        const result = await authorize({ ...request, amount: sent });
        return result.outcome === 'success' ? { ...result, ...reported } : result;
      });
      const refunds = vi.spyOn(s.port, 'refund');
      const placed = await s.place(await s.hold());
      expect(placed).toMatchObject({ outcome: 'failed', reason: 'provider_error' });
      const bookingId = placed.booking.id;
      const view = await getBooking(s.deps, bookingId);
      expect(view.payment).toMatchObject({ paidAmount: refund, refundedAmount: refund });
      expect(view.payment.attempts).toMatchObject([
        { operation: 'authorize', status: 'succeeded', errorCode: 'amount_mismatch' },
        { operation: 'refund', status: 'succeeded', amount: refund },
      ]);
      expect(refunds.mock.calls.map(([request]) => [request.amount, request.currency])).toEqual([
        [refund, 'USD'],
      ]);
      // Undone, yet the adapter or the provider is wrong: staff check it at the provider.
      const { items } = await listBookingsForAdmin(s.deps, admin, {});
      expect(items.find((item) => item.id === bookingId)?.paymentAttention).toBe(true);
    }
  });

  it('refunds what a late charge reports taking once its booking has ended, and flags it', async () => {
    const admin = await createTestAdmin();
    // A hundred times the total (a unit bug), or a negative amount, which is no money: then the
    // request's amount is what was taken and refunded.
    for (const [reported, refund] of [
      [TOTAL * 100, TOTAL * 100],
      [-5, TOTAL],
    ] as const) {
      const s = await setup({ timeoutsApplied: true, authorizeCaptures: true });
      s.port.queue('authorize', 'timeout');
      const placed = await s.place(await s.hold());
      const bookingId = placed.booking.id;
      s.clock.advance({ minutes: 16 });
      expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 1 });
      const retrieve = s.port.retrieve;
      vi.spyOn(s.port, 'retrieve')
        .mockResolvedValueOnce(TIMED_OUT)
        .mockImplementationOnce(async (request) => {
          const found = await retrieve(request);
          return found?.outcome === 'success' ? { ...found, amount: reported } : found;
        });
      expect(await retryPayment(s.deps, { bookingId })).toMatchObject({
        outcome: 'failed',
        reason: 'hold_expired',
      });
      expect(await resolvePendingPayments(s.deps), String(reported)).toMatchObject({
        settled: 2,
        refunded: 1,
        failed: 0,
      });
      const view = await getBooking(s.deps, bookingId);
      expect(view).toMatchObject({
        status: 'cancelled',
        cancellation: { code: 'hold_expired' },
        payment: { paidAmount: refund, refundedAmount: refund },
      });
      expect(view.payment.attempts).toMatchObject([
        { operation: 'authorize', status: 'succeeded', errorCode: 'amount_mismatch' },
        { operation: 'refund', status: 'succeeded', amount: refund },
      ]);
      const { items } = await listBookingsForAdmin(s.deps, admin, {});
      expect(items.find((item) => item.id === bookingId)?.paymentAttention).toBe(true);
    }
  });

  it('records what a capture or refund reports moving when that is another amount, and flags it', async () => {
    const admin = await createTestAdmin();
    const attention = async (s: Scenario, bookingId: string) => {
      const { items } = await listBookingsForAdmin(s.deps, admin, {});
      return items.find((item) => item.id === bookingId)?.paymentAttention;
    };
    const s = await setup();
    const capture = s.port.capture;
    vi.spyOn(s.port, 'capture').mockImplementation(async (request) => {
      const result = await capture(request);
      return result.outcome === 'success' ? { ...result, amount: TOTAL / 100 } : result;
    });
    const placed = await s.place(await s.hold());
    expect(placed).toMatchObject({
      outcome: 'confirmed',
      booking: { payment: { paidAmount: 693 } },
    });
    expect(placed.booking.payment.attempts).toMatchObject([
      { operation: 'authorize', status: 'succeeded', errorCode: null },
      { operation: 'capture', status: 'succeeded', amount: TOTAL, errorCode: 'amount_mismatch' },
    ]);
    expect(await attention(s, placed.booking.id)).toBe(true);

    // Less than asked, and more than was paid: refundedAmount never passes paidAmount.
    for (const [reported, refunded] of [
      [TOTAL / 100, 693],
      [TOTAL * 100, TOTAL],
      [-5, TOTAL],
    ] as const) {
      const t = await setup();
      const bookingId = (await t.place(await t.hold())).booking.id;
      const refund = t.port.refund;
      vi.spyOn(t.port, 'refund').mockImplementation(async (request) => {
        const result = await refund(request);
        return result.outcome === 'success' ? { ...result, amount: reported } : result;
      });
      const cancelled = await cancelBooking(t.deps, { bookingId, admin });
      expect(cancelled.booking.payment, String(reported)).toMatchObject({
        paidAmount: TOTAL,
        refundedAmount: refunded,
      });
      expect(cancelled.booking.payment.attempts.at(-1)).toMatchObject({
        operation: 'refund',
        status: 'succeeded',
        amount: TOTAL,
        errorCode: 'amount_mismatch',
      });
      expect(await attention(t, bookingId)).toBe(true);
    }
  });

  it('settles the other attempts when one adapter call rejects, and reports it', async () => {
    const s = await setup({ total: 2 });
    s.port.queue('authorize', 'timeout', 'timeout');
    const first = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ seconds: 1 });
    const second = (await s.place(await s.hold())).booking.id;
    const retrieve = s.port.retrieve;
    vi.spyOn(s.port, 'retrieve').mockImplementation((request) =>
      request.idempotencyKey === key(first, 'authorize')
        ? Promise.reject(new Error('adapter bug'))
        : retrieve(request),
    );
    const errors: unknown[] = [];
    const onError = (error: unknown, attempt: unknown) => errors.push([String(error), attempt]);
    expect(await resolvePendingPayments(s.deps, { onError })).toMatchObject({
      confirmed: 1,
      failed: 1,
    });
    expect(errors).toEqual([
      ['Error: adapter bug', { bookingId: first, operation: 'authorize', attemptNo: 1 }],
    ]);
    expect((await getBooking(s.deps, second)).status).toBe('confirmed');
    expect(await s.attempts(first)).toEqual([['authorize', 1, 'timed_out']]);
  });

  it('shows an action whose answer was lost while the hold lasts', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const authorize = s.port.authorize;
    vi.spyOn(s.port, 'authorize').mockImplementationOnce(async (request) => {
      await authorize(request);
      return TIMED_OUT;
    });
    const placed = await s.place(await s.hold(), { payment: { method: 'app_wallet' } });
    expect(placed).toMatchObject({ outcome: 'pending', reason: 'timeout' });
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'action_required',
      action: { type: 'redirect' },
    });
    expect(await s.attempts(placed.booking.id)).toEqual([['authorize', 1, 'requires_action']]);
  });

  it('cancels an expired session whose lookup failed, and lets the cancel decide', async () => {
    const s = await setup();
    s.port.queue('authorize', 'action_required');
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ minutes: 15 });
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce(TIMED_OUT);
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 2, cancelled: 1 });
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'failed'],
      ['cancel_authorization', 1, 'succeeded'],
    ]);
    expect((await getBooking(s.deps, bookingId)).cancellation?.code).toBe('hold_expired');
  });

  it('ends with its decline a payment found declined after its booking was cancelled', async () => {
    const s = await setup();
    s.port.queue('authorize', 'timeout');
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ minutes: 16 });
    await sweepExpiredHolds(s.deps);
    vi.spyOn(s.port, 'retrieve').mockResolvedValueOnce(TIMED_OUT).mockResolvedValueOnce(DECLINED);
    expect((await retryPayment(s.deps, { bookingId })).outcome).toBe('failed');
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 1, failed: 0 });
    expect(await s.attempts(bookingId)).toEqual([['authorize', 1, 'declined']]);
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0 });
    expect((await getBooking(s.deps, bookingId)).cancellation?.code).toBe('hold_expired');
  });

  it('takes the attempts that waited longest first, so abandoned sessions do not block a refund', async () => {
    const s = await setup({ total: 4 });
    s.port.queue('authorize', 'action_required', 'action_required', 'action_required');
    s.port.queue('cancel_authorization', 'declined', 'declined', 'declined');
    for (let i = 0; i < 3; i++) await s.place(await s.hold());
    s.clock.advance({ minutes: 15 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ cancelled: 3 });
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ seconds: 1 });
    s.port.queue('refund', 'timeout');
    await cancelBooking(s.deps, { bookingId, admin: await createTestAdmin() });
    s.clock.advance({ seconds: 1 });
    expect(await resolvePendingPayments(s.deps, { limit: 3 })).toMatchObject({ refunded: 0 });
    s.clock.advance({ seconds: 1 });
    expect(await resolvePendingPayments(s.deps, { limit: 3 })).toMatchObject({ refunded: 1 });
    expect((await getBooking(s.deps, bookingId)).payment.refundedAmount).toBe(TOTAL);
  });

  it('puts timed-out payments of cancelled bookings whose lookups decide nothing behind a refund', async () => {
    const s = await setup({ total: 4 });
    s.port.queue('authorize', 'timeout', 'timeout', 'timeout');
    const unknown: string[] = [];
    for (let i = 0; i < 3; i++) {
      unknown.push(key((await s.place(await s.hold())).booking.id, 'authorize'));
    }
    s.clock.advance({ minutes: 16 });
    expect(await sweepExpiredHolds(s.deps)).toEqual({ released: 3 });
    const retrieve = s.port.retrieve;
    vi.spyOn(s.port, 'retrieve').mockImplementation((request) =>
      unknown.includes(request.idempotencyKey) ? Promise.resolve(TIMED_OUT) : retrieve(request),
    );
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0, cancelled: 3 });
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ seconds: 1 });
    s.port.queue('refund', 'timeout');
    await cancelBooking(s.deps, { bookingId, admin: await createTestAdmin() });
    s.clock.advance({ seconds: 1 });
    expect(await resolvePendingPayments(s.deps, { limit: 3 })).toMatchObject({ refunded: 0 });
    s.clock.advance({ seconds: 1 });
    expect(await resolvePendingPayments(s.deps, { limit: 3 })).toMatchObject({ refunded: 1 });
    expect((await getBooking(s.deps, bookingId)).payment.refundedAmount).toBe(TOTAL);
    expect(s.calls('authorize')).toHaveLength(4);
  });

  it('puts an attempt whose adapter call rejects behind the others', async () => {
    const s = await setup({ total: 2 });
    s.port.queue('authorize', 'timeout', 'timeout');
    const first = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ seconds: 1 });
    const second = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ seconds: 1 });
    const retrieve = s.port.retrieve;
    vi.spyOn(s.port, 'retrieve').mockImplementation((request) =>
      request.idempotencyKey === key(first, 'authorize')
        ? Promise.reject(new Error('adapter bug'))
        : retrieve(request),
    );
    expect(await resolvePendingPayments(s.deps, { limit: 1 })).toMatchObject({ failed: 1 });
    expect(await resolvePendingPayments(s.deps, { limit: 1 })).toMatchObject({
      confirmed: 1,
      failed: 0,
    });
    expect((await getBooking(s.deps, second)).status).toBe('confirmed');
    expect(await s.attempts(first)).toEqual([['authorize', 1, 'timed_out']]);
  });

  it('answers from the booking when an adapter call rejects after the request wrote', async () => {
    const s = await setup();
    vi.spyOn(s.port, 'authorize').mockRejectedValueOnce(new Error('adapter bug'));
    const placed = await s.place(await s.hold());
    expect(placed).toMatchObject({ outcome: 'pending', reason: 'provider_error' });
    expect(placed.booking.payment.attempts).toMatchObject([
      { operation: 'authorize', status: 'failed', errorCode: 'adapter_rejected', retryable: true },
    ]);
    vi.spyOn(s.port, 'retrieve').mockRejectedValueOnce(new Error('adapter bug'));
    expect(await retryPayment(s.deps, { bookingId: placed.booking.id })).toMatchObject({
      outcome: 'confirmed',
    });
    expect(s.port.applied('authorize')).toEqual([key(placed.booking.id, 'authorize')]);
  });

  it('flags for staff a cancelled booking whose payment lookups decide nothing', async () => {
    const s = await setup();
    s.port.queue('authorize', 'timeout');
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ minutes: 16 });
    await sweepExpiredHolds(s.deps);
    const retrieve = vi.spyOn(s.port, 'retrieve').mockResolvedValue(LOOKUP_FAILED);
    for (let run = 0; run < 3; run++) await resolvePendingPayments(s.deps);
    const admin = await createTestAdmin();
    const row = async () =>
      (await listBookingsForAdmin(s.deps, admin, {})).items.find((item) => item.id === bookingId);
    expect(await row()).toMatchObject({ status: 'cancelled', paymentAttention: true });
    expect(await s.attempts(bookingId)).toEqual([['authorize', 1, 'timed_out']]);
    retrieve.mockResolvedValue(DECLINED);
    await resolvePendingPayments(s.deps);
    expect(await row()).toMatchObject({ status: 'cancelled', paymentAttention: false });
  });

  it('names and moves back the capture a late success sent when that capture rejects', async () => {
    const s = await setup({ timeoutsApplied: true });
    s.port.queue('authorize', 'timeout');
    const bookingId = (await s.place(await s.hold())).booking.id;
    s.clock.advance({ minutes: 3 });
    vi.spyOn(s.port, 'capture').mockImplementationOnce(async () => {
      s.clock.advance({ seconds: 30 });
      throw new Error('capture adapter bug');
    });
    const errors: unknown[] = [];
    const onError = (error: unknown, attempt: unknown) => errors.push([String(error), attempt]);
    expect(await resolvePendingPayments(s.deps, { onError })).toMatchObject({
      settled: 1,
      confirmed: 1,
      failed: 1,
    });
    expect(errors).toEqual([
      ['Error: capture adapter bug', { bookingId, operation: 'capture', attemptNo: 1 }],
    ]);
    const { attempts } = (await getBooking(s.deps, bookingId)).payment;
    expect(attempts).toMatchObject([
      { operation: 'authorize', status: 'succeeded' },
      { operation: 'capture', status: 'pending', requestedAt: s.clock.now() },
    ]);
    s.clock.advance({ minutes: 2 });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ captured: 1, failed: 0 });
  });
});

describeDb('cancelBooking, stay transitions and the outbox', (database) => {
  let current: Scenario | undefined;
  const setup = async (options?: Parameters<typeof scenario>[1]) => {
    current = await scenario(database, { total: 4, ...options });
    return current;
  };
  afterEach(async () => {
    if (current) expect(await findInventoryDrift(current.db)).toEqual([]);
    current = undefined;
  });

  /**
   * 1 March 2028, one night: 30,000 + cleaning 3,000 + 10% tax. Check-in 15:00 at UTC+12 = 03:00Z.
   */
  const marchFirst = stayOf('2028-03-01', '2028-03-02');
  const MARCH_TOTAL = 36_300;

  it('keeps no staff note or provider text on a booking cancelled after its guest was erased', async () => {
    const s = await setup();
    const placed = await s.place(await s.hold({ stay: marchFirst }));
    const bookingId = placed.booking.id;
    expect(await eraseProfile(s.deps, placed.booking.guestProfileId)).toBe('anonymized');
    const cancelled = await cancelBooking(s.deps, {
      bookingId,
      admin: await createTestAdmin(),
      reason: 'Ms Kim called from +821012345678',
    });
    expect(cancelled.booking.cancellation).toMatchObject({ code: 'staff_cancelled', reason: null });
    expect(cancelled.booking.payment.refundedAmount).toBe(MARCH_TOTAL);
    const refund = await s.db.orm.public.PaymentAttempt.where({ bookingId, operation: 'refund' })
      .select('status', 'providerResponse', 'errorMessage')
      .first();
    expect(refund).toEqual({ status: 'succeeded', providerResponse: null, errorMessage: null });
  });

  it("refunds by the stored policy, measured in the property's zone", async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    const refunds = vi.spyOn(s.port, 'refund');
    const book = async (ratePlanId = s.ratePlanId) =>
      (await s.place(await s.hold({ stay: marchFirst, ratePlanId }))).booking.id;
    const cases = [
      // exactly 48 h before 15:00 local on 1 March 2028 (a leap year: 28 Feb, 15:00 local)
      { at: '2028-02-28T03:00:00.000Z', fee: 0, refund: MARCH_TOTAL, free: true },
      // one second later the 50% window applies (floor of half)
      { at: '2028-02-28T03:00:01.000Z', fee: 18_150, refund: 18_150, free: false },
      // 23:59 local on 29 Feb is under 24 h before check-in: no window, 100%
      { at: '2028-02-29T11:59:00.000Z', fee: MARCH_TOTAL, refund: 0, free: false },
    ];
    for (const expected of cases) {
      const bookingId = await book();
      s.clock.set(expected.at);
      const preview = await previewCancellation(s.deps, bookingId);
      expect(preview).toMatchObject({ fee: expected.fee, refund: expected.refund });
      const result = await cancelBooking(s.deps, { bookingId, admin, reason: 'Guest asked' });
      expect(result.evaluation).toEqual(preview);
      expect(result.evaluation.freeCancellation).toBe(expected.free);
      expect(result.booking).toMatchObject({
        status: 'cancelled',
        cancellation: {
          by: 'admin',
          code: 'staff_cancelled',
          reason: 'Guest asked',
          fee: expected.fee,
          at: new Date(expected.at),
        },
        payment: { paidAmount: MARCH_TOTAL, refundedAmount: expected.refund },
      });
      if (expected.refund > 0) {
        const capture = await s.db.orm.public.PaymentAttempt.where({
          bookingId,
          operation: 'capture',
        }).first();
        expect(capture?.providerReference).toMatch(/^fake_/);
        expect(refunds.mock.lastCall?.[0]).toMatchObject({
          idempotencyKey: key(bookingId, 'refund'),
          providerReference: capture?.providerReference,
          amount: expected.refund,
          reason: 'admin_cancellation',
        });
        expect(result.refund).toMatchObject({ outcome: 'success', status: 'refunded' });
        expect(result.booking.payment.attempts.at(-1)).toMatchObject({
          operation: 'refund',
          status: 'succeeded',
          amount: expected.refund,
        });
      } else {
        expect(result.refund).toBeNull();
        expect(result.booking.payment.attempts.map((a) => a.operation)).toEqual([
          'authorize',
          'capture',
        ]);
      }
      const cancellation = (await payloads(s.db, bookingId)).find(
        (m) => m.kind === 'booking_cancellation',
      );
      expect(cancellation?.payload).toMatchObject({
        status: 'cancelled',
        cancellationFee: expected.fee,
        refundAmount: expected.refund,
      });
      s.clock.set(FIXED_NOW);
    }
    const nonRefundable = await book(s.nonRefundablePlanId);
    const kept = await cancelBooking(s.deps, { bookingId: nonRefundable, admin });
    expect(kept.evaluation).toMatchObject({ chargeBasisPoints: 10000, refund: 0 });
    expect(kept.refund).toBeNull();
    expect(await s.free(marchFirst)).toBe(4);
    expect(s.port.applied('refund')).toHaveLength(2);
  });

  it('refuses from a direct call a staff note Postgres cannot store, before cancelling', async () => {
    const s = await setup();
    const placed = await s.place(await s.hold());
    const admin = await createTestAdmin();
    for (const reason of ['Guest\u0000called', '😀'.repeat(1001)]) {
      await expect(
        cancelBooking(s.deps, { bookingId: placed.booking.id, admin, reason }),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: 'reason', code: 'VALIDATION_FAILED' }] },
      });
    }
    expect((await getBooking(s.deps, placed.booking.id)).status).toBe('confirmed');
  });

  it('answers a staff cancel whose refund call rejects from the booking, and refunds later', async () => {
    const s = await setup();
    const placed = await s.place(await s.hold());
    vi.spyOn(s.port, 'refund').mockRejectedValueOnce(new Error('adapter bug'));
    const result = await cancelBooking(s.deps, {
      bookingId: placed.booking.id,
      admin: await createTestAdmin(),
    });
    expect(result.booking.status).toBe('cancelled');
    expect(result.refund).toMatchObject({
      outcome: 'error',
      errorCode: 'adapter_rejected',
      retryable: true,
    });
    expect(result.booking.payment.attempts.at(-1)).toMatchObject({
      operation: 'refund',
      status: 'failed',
      retryable: true,
    });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ refunded: 1, failed: 0 });
    expect((await getBooking(s.deps, placed.booking.id)).payment.refundedAmount).toBe(TOTAL);
  });

  it('settles a timed-out refund once through the resolver', async () => {
    const s = await setup();
    s.port.queue('refund', 'timeout');
    const placed = await s.place(await s.hold());
    const result = await cancelBooking(s.deps, {
      bookingId: placed.booking.id,
      admin: await createTestAdmin(),
    });
    expect(result.refund).toMatchObject({ outcome: 'timeout' });
    expect(result.booking.payment).toMatchObject({ refundedAmount: 0 });
    expect(result.booking.payment.attempts.at(-1)).toMatchObject({
      operation: 'refund',
      status: 'timed_out',
    });
    expect(await resolvePendingPayments(s.deps)).toEqual({
      settled: 1,
      confirmed: 0,
      cancelled: 0,
      captured: 0,
      refunded: 1,
      failed: 0,
    });
    expect(s.calls('refund')).toEqual([
      key(placed.booking.id, 'refund'),
      key(placed.booking.id, 'refund'),
    ]);
    expect(s.port.applied('refund')).toHaveLength(1);
    expect((await getBooking(s.deps, placed.booking.id)).payment.refundedAmount).toBe(TOTAL);
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ settled: 0, refunded: 0 });
    expect(s.calls('refund')).toHaveLength(2);
  });

  it('finds a refund that went through despite the timeout without sending it again', async () => {
    const s = await setup({ timeoutsApplied: true });
    s.port.queue('refund', 'timeout');
    const placed = await s.place(await s.hold());
    await cancelBooking(s.deps, { bookingId: placed.booking.id, admin: await createTestAdmin() });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ refunded: 1 });
    expect(s.calls('refund')).toHaveLength(1);
    expect((await getBooking(s.deps, placed.booking.id)).payment.refundedAmount).toBe(TOTAL);
  });

  it('retries a retryable refund error and leaves a non-retryable one visible', async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    s.port.queue('refund', 'retryable_error', 'error');
    const flaky = await s.place(await s.hold());
    const broken = await s.place(await s.hold());
    const first = await cancelBooking(s.deps, { bookingId: flaky.booking.id, admin });
    expect(first.refund).toMatchObject({ outcome: 'error', retryable: true });
    const second = await cancelBooking(s.deps, { bookingId: broken.booking.id, admin });
    expect(second.refund).toMatchObject({ outcome: 'error', retryable: false });
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ refunded: 1 });
    expect((await getBooking(s.deps, flaky.booking.id)).payment.refundedAmount).toBe(TOTAL);
    const view = await getBooking(s.deps, broken.booking.id);
    expect(view.payment.refundedAmount).toBe(0);
    expect(view.payment.attempts.at(-1)).toMatchObject({
      operation: 'refund',
      status: 'failed',
      retryable: false,
      errorCode: 'invalid_request',
    });
    const calls = s.port.calls.length;
    await resolvePendingPayments(s.deps);
    expect(s.port.calls.length).toBe(calls);
  });

  it('waits for an unsettled capture, then cancels an authorization that was never captured', async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    s.port.queue('capture', 'timeout');
    const waiting = await s.place(await s.hold());
    expect(waiting.booking).toMatchObject({ status: 'confirmed', payment: { paidAmount: 0 } });
    expect(await failure(cancelBooking(s.deps, { bookingId: waiting.booking.id, admin }))).toBe(
      'PAYMENT_IN_PROGRESS',
    );
    expect(await resolvePendingPayments(s.deps)).toMatchObject({ captured: 1 });
    expect((await getBooking(s.deps, waiting.booking.id)).payment.paidAmount).toBe(TOTAL);

    s.port.queue('capture', 'error');
    const uncaptured = await s.place(await s.hold());
    expect(uncaptured.booking.payment.paidAmount).toBe(0);
    const result = await cancelBooking(s.deps, { bookingId: uncaptured.booking.id, admin });
    expect(result.refund).toMatchObject({ outcome: 'success', status: 'cancelled' });
    expect(result.evaluation.fee).toBe(0);
    expect(result.booking.payment.attempts.map((a) => [a.operation, a.status])).toEqual([
      ['authorize', 'succeeded'],
      ['capture', 'failed'],
      ['cancel_authorization', 'succeeded'],
    ]);
    expect(s.calls('refund')).toEqual([]);
  });

  it('charges nothing for an authorization never captured, even inside a charged window', async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    s.port.queue('capture', 'error');
    const uncaptured = await s.place(await s.hold());
    const bookingId = uncaptured.booking.id;
    expect(uncaptured.booking.payment.paidAmount).toBe(0);
    // Past the last window (check-in 2028-02-28 15:00 at UTC+12 less 24 hours): 100% charged.
    s.clock.set('2028-02-27T04:00:00.000Z');
    expect((await previewCancellation(s.deps, bookingId)).chargeBasisPoints).toBe(10_000);
    const result = await cancelBooking(s.deps, { bookingId, admin });
    expect(result.evaluation).toMatchObject({ fee: 0, refund: 0 });
    expect(result.booking.cancellation).toMatchObject({ fee: 0 });
    expect(result.booking.payment.attempts.map((a) => [a.operation, a.status])).toEqual([
      ['authorize', 'succeeded'],
      ['capture', 'failed'],
      ['cancel_authorization', 'succeeded'],
    ]);
    const cancellation = (await payloads(s.db, bookingId)).find(
      (message) => message.kind === 'booking_cancellation',
    );
    expect(cancellation?.payload).toMatchObject({ cancellationFee: 0, refundAmount: 0 });
    expect(s.calls('refund')).toEqual([]);
    // Released at the provider, whatever amount its answer names: nothing for staff to settle.
    const { items } = await listBookingsForAdmin(s.deps, admin, {});
    expect(items.find((item) => item.id === bookingId)?.paymentAttention).toBe(false);
  });

  it('flags for staff an authorization a cancel could not release', async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    s.port.queue('capture', 'error');
    s.port.queue('cancel_authorization', 'error');
    const bookingId = (await s.place(await s.hold())).booking.id;
    const cancelled = await cancelBooking(s.deps, { bookingId, admin });
    expect(cancelled.refund).toMatchObject({ outcome: 'error', retryable: false });
    await resolvePendingPayments(s.deps);
    expect(await s.attempts(bookingId)).toEqual([
      ['authorize', 1, 'succeeded'],
      ['capture', 1, 'failed'],
      ['cancel_authorization', 1, 'failed'],
    ]);
    const { items } = await listBookingsForAdmin(s.deps, admin, {});
    expect(items.find((item) => item.id === bookingId)).toMatchObject({
      status: 'cancelled',
      paymentAttention: true,
    });
  });

  it('cancels a pending booking without money or email, and refuses what the states do not allow', async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    s.port.queue('authorize', 'declined');
    const holdId = await s.hold();
    const pending = await s.place(holdId);
    const result = await cancelBooking(s.deps, { bookingId: pending.booking.id, admin });
    expect(result).toMatchObject({ refund: null, booking: { status: 'cancelled' } });
    expect((await s.db.orm.public.Hold.where({ id: holdId }).first())?.releaseReason).toBe('admin');
    expect(await payloads(s.db, pending.booking.id)).toEqual([]);
    expect(await failure(cancelBooking(s.deps, { bookingId: pending.booking.id, admin }))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(await failure(previewCancellation(s.deps, pending.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(
      await failure(
        cancelBooking(s.deps, { bookingId: '00000000-0000-4000-8000-000000000000', admin }),
      ),
    ).toBe('BOOKING_NOT_FOUND');
    s.port.queue('authorize', 'action_required');
    const open = await s.place(await s.hold());
    expect(await failure(cancelBooking(s.deps, { bookingId: open.booking.id, admin }))).toBe(
      'PAYMENT_IN_PROGRESS',
    );
    expect(await s.free()).toBe(3);
  });

  it('checks in from the check-in date, marks no-shows only after it and keeps their rooms', async () => {
    const s = await setup();
    const admin = await createTestAdmin();
    const stay = await s.place(await s.hold());
    const absent = await s.place(await s.hold());
    const pendingHold = await s.hold();
    s.port.queue('authorize', 'declined');
    const pending = await s.place(pendingHold);
    expect(await failure(checkInBooking(s.deps, admin, stay.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(await failure(markNoShow(s.deps, admin, absent.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    // 28 Feb 00:00 local (UTC+12) is still 27 Feb in UTC
    s.clock.set('2028-02-27T12:00:00.000Z');
    const inHouse = await checkInBooking(s.deps, admin, stay.booking.id);
    expect(inHouse).toMatchObject({ status: 'checked_in', checkedInAt: s.clock.now() });
    expect(await failure(cancelBooking(s.deps, { bookingId: stay.booking.id, admin }))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(await failure(markNoShow(s.deps, admin, stay.booking.id))).toBe('BOOKING_STATE_INVALID');
    expect(await failure(checkInBooking(s.deps, admin, pending.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    // a guest may still arrive late on the arrival day: 23:59:59 local on 28 Feb
    s.clock.set('2028-02-28T11:59:59.000Z');
    expect(await failure(markNoShow(s.deps, admin, absent.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    s.clock.set('2028-02-28T12:00:00.000Z');
    const noShow = await markNoShow(s.deps, admin, absent.booking.id);
    expect(noShow).toMatchObject({ status: 'no_show', noShowAt: s.clock.now() });
    s.clock.set('2028-02-29T23:00:00.000Z');
    const left = await checkOutBooking(s.deps, admin, stay.booking.id);
    expect(left).toMatchObject({ status: 'checked_out', checkedOutAt: s.clock.now() });
    expect(await failure(checkInBooking(s.deps, admin, stay.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(await failure(checkOutBooking(s.deps, admin, absent.booking.id))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(await failure(cancelBooking(s.deps, { bookingId: absent.booking.id, admin }))).toBe(
      'BOOKING_STATE_INVALID',
    );
    expect(await retryPayment(s.deps, { bookingId: absent.booking.id })).toMatchObject({
      outcome: 'confirmed',
      booking: { status: 'no_show' },
    });
    expect(await retryPayment(s.deps, { bookingId: stay.booking.id })).toMatchObject({
      outcome: 'confirmed',
      booking: { status: 'checked_out' },
    });
    const kept = await s.db.orm.public.NightAllocation.where({
      bookingId: absent.booking.id,
      releasedAt: null,
    }).all();
    expect(kept).toHaveLength(2);
  });

  it('finds a booking by its reference as a guest types it', async () => {
    const s = await setup();
    const placed = await s.place(await s.hold());
    const typed = ` ${placed.booking.reference.toLowerCase().slice(0, 5)}-${placed.booking.reference.slice(5)} `;
    expect((await findBookingByReference(s.deps, typed))?.id).toBe(placed.booking.id);
    expect(await findBookingByReference(s.deps, '0000000000')).toBeNull();
    expect(await findBookingByReference(s.deps, 'not a reference')).toBeNull();
    expect(await failure(getBooking(s.deps, '00000000-0000-4000-8000-000000000000'))).toBe(
      'BOOKING_NOT_FOUND',
    );
  });

  it('queues exactly one message per kind, in the booking locale, naming each fee', async () => {
    const s = await setup();
    const placed = await s.place(await s.hold(), { guest: guestInput({ locale: 'ja' }) });
    const bookingId = placed.booking.id;
    await s.place(placed.booking.holdId);
    await s.db.transaction((tx) =>
      enqueueBookingMessage(
        tx,
        { kind: 'booking_confirmation', bookingId, now: s.clock.now() },
        s.deps.settings,
      ),
    );
    // A later change of the property's time leaves the booking's own check-in time in its emails.
    await s.db.orm.public.Property.where({ id: s.fixture.property.id }).updateAndCount({
      checkInTime: '14:00',
    });
    await cancelBooking(s.deps, { bookingId, admin: await createTestAdmin() });
    await s.db.transaction((tx) =>
      enqueueBookingMessage(
        tx,
        { kind: 'booking_cancellation', bookingId, now: s.clock.now() },
        s.deps.settings,
      ),
    );
    const messages = await payloads(s.db, bookingId);
    expect(messages.map((m) => [m.kind, m.locale, m.toEmail])).toEqual([
      ['booking_cancellation', 'ja', 'minjun.kim@example.com'],
      ['booking_confirmation', 'ja', 'minjun.kim@example.com'],
    ]);
    for (const { payload } of messages) {
      expect(payload).toMatchObject({
        bookingId,
        locale: 'ja',
        propertyName: `Test Property ${n}`,
        propertyAddress: `${n} Example Street, Example Bay, Example State, 00000`,
        checkInTime: '15:00',
        checkOutTime: '11:00',
        roomSubtotal: 60_000,
        feeTotal: 3_000,
        taxAmount: 6_300,
        total: TOTAL,
        policyText: renderPolicyText(
          placed.booking.policy.snapshot,
          'ja',
          i18nFor(s.deps.settings),
        ),
      });
      expect(payload.lines.map((line) => [line.kind, line.name, line.amount])).toEqual([
        ['room_night', null, 30_000],
        ['room_night', null, 30_000],
        ['fee', '清掃料', 3_000],
        ['tax', 'Tax', 6_300],
      ]);
    }
    expect(messages[0]?.payload).toMatchObject({ cancellationFee: 0, refundAmount: TOTAL });
    expect(messages[1]?.payload).toMatchObject({ cancellationFee: null, refundAmount: null });

    const silent = await s.place(await s.hold());
    await s.db.orm.public.Booking.where({ id: silent.booking.id }).updateAndCount({
      guestEmail: null,
    });
    await cancelBooking(s.deps, { bookingId: silent.booking.id, admin: await createTestAdmin() });
    expect((await payloads(s.db, silent.booking.id)).map((m) => m.kind)).toEqual([
      'booking_confirmation',
    ]);
  });

  it('refreshes the profile from a booking confirmed in a later request, with its consent', async () => {
    const s = await setup();
    const profile = (id: string) => s.db.orm.public.GuestProfile.where({ id }).first();
    const first = await s.place(await s.hold());
    const profileId = first.booking.guestProfileId;
    expect(await profile(profileId)).toMatchObject({
      detailsBookingId: first.booking.id,
      marketingEmailConsent: true,
    });
    const later = async (marketingEmailConsent: boolean, locale: Locale) => {
      s.port.queue('authorize', 'action_required');
      const placed = await s.place(await s.hold(), {
        guest: guestInput({ marketingEmailConsent, locale }),
      });
      expect(placed.booking.guestProfileId).toBe(profileId);
      expect(await profile(profileId)).not.toMatchObject({ detailsBookingId: placed.booking.id });
      s.port.completeAction(key(placed.booking.id, 'authorize'), 'success');
      s.clock.advance({ seconds: 120 });
      await resolvePendingPayments(s.deps, { bookingId: placed.booking.id });
      return placed.booking.id;
    };
    const optOut = await later(false, 'ja');
    expect(await profile(profileId)).toMatchObject({
      detailsBookingId: optOut,
      preferredLocale: 'ja',
      marketingEmailConsent: false,
    });
    const optIn = await later(true, 'zh-TW');
    expect(await profile(profileId)).toMatchObject({
      detailsBookingId: optIn,
      preferredLocale: 'zh-TW',
      marketingEmailConsent: true,
    });
  });
});

describeDb(
  'a booking in another currency at a property whose prices include the tax',
  (database) => {
    let current: Scenario | undefined;
    // Kuwaiti dinars, three minor-unit digits: 38,000 fils a night, with 10% tax in the price.
    const kwd = {
      nightlyRate: 38_000,
      property: {
        currency: 'KWD',
        pricesIncludeTax: true,
        taxBasisPoints: 1000,
        taxRounding: 'floor',
      },
    } as const;
    /** 2 x 38,000 + cleaning 3,000, as entered: the guest pays exactly that. */
    const KWD_TOTAL = 79_000;
    const setup = async (options?: Parameters<typeof scenario>[1]) => {
      current = await scenario(database, { fixture: kwd, ...options });
      return current;
    };
    afterEach(async () => {
      if (current) expect(await findInventoryDrift(current.db)).toEqual([]);
      current = undefined;
    });

    /** The currency of every request the port received that carries one. */
    function currencies(port: FakePaymentPort) {
      const spies = (['authorize', 'capture', 'refund', 'retrieve'] as const).map(
        (operation) => [operation, vi.spyOn(port, operation)] as const,
      );
      return () =>
        spies.flatMap(([operation, spy]) =>
          spy.mock.calls.map(([request]) => [operation, request.currency] as const),
        );
    }
    const attemptCurrencies = async (s: Scenario, bookingId: string) =>
      (await getBooking(s.deps, bookingId)).payment.attempts.map((a) => [
        a.operation,
        a.attemptNo,
        a.currency,
      ]);

    it('books, retries, captures and refunds in the property currency, at exactly the entered prices', async () => {
      const s = await setup();
      const seen = currencies(s.port);
      s.port.queue('authorize', 'declined');
      const placed = await s.place(await s.hold());
      expect(placed.outcome).toBe('declined');
      const bookingId = placed.booking.id;
      expect(
        await retryPayment(s.deps, {
          bookingId,
          payment: { method: 'card', token: 'tok_second' },
        }),
      ).toMatchObject({ outcome: 'confirmed' });
      expect(await s.booking((await getBooking(s.deps, bookingId)).holdId)).toMatchObject({
        currency: 'KWD',
        taxIncluded: true,
        roomSubtotal: 76_000,
        feeTotal: 3_000,
        // 79,000 x 1000 / 11,000 = 7,181.8, rounded down: the part of the total that is tax.
        taxAmount: 7_181,
        total: KWD_TOTAL,
        paidAmount: KWD_TOTAL,
      });
      const view = await getBooking(s.deps, bookingId);
      expect(view).toMatchObject({
        currency: 'KWD',
        quote: { taxIncluded: true, total: KWD_TOTAL },
      });
      await cancelBooking(s.deps, { bookingId, admin: await createTestAdmin() });
      expect(await attemptCurrencies(s, bookingId)).toEqual([
        ['authorize', 1, 'KWD'],
        ['authorize', 2, 'KWD'],
        ['capture', 1, 'KWD'],
        ['refund', 1, 'KWD'],
      ]);
      const calls = seen();
      expect(calls.map(([operation]) => operation)).toEqual(
        expect.arrayContaining(['authorize', 'capture', 'refund']),
      );
      expect(calls.every(([, currency]) => currency === 'KWD')).toBe(true);
      expect((await getBooking(s.deps, bookingId)).payment.refundedAmount).toBe(KWD_TOTAL);
    });

    it('undoes an abandoned session and a late success in the booking currency', async () => {
      const s = await setup();
      const seen = currencies(s.port);
      s.port.queue('authorize', 'action_required');
      s.port.queue('cancel_authorization', 'declined');
      const holdId = await s.hold();
      const bookingId = (await s.place(holdId)).booking.id;
      s.clock.advance({ seconds: 120 });
      await expireHoldNow(s.db, holdId, s.clock.now());
      const release = s.port.pause('cancel_authorization');
      const resolving = resolvePendingPayments(s.deps);
      await vi.waitFor(() => expect(s.calls('cancel_authorization')).toHaveLength(1));
      s.port.completeAction(key(bookingId, 'authorize'), 'success');
      release();
      await resolving;
      expect(await attemptCurrencies(s, bookingId)).toEqual([
        ['authorize', 1, 'KWD'],
        ['cancel_authorization', 1, 'KWD'],
        ['cancel_authorization', 2, 'KWD'],
      ]);
      expect(seen().every(([, currency]) => currency === 'KWD')).toBe(true);
    });

    it('refunds a charged late success in the booking currency', async () => {
      const s = await setup({ authorizeCaptures: true });
      const seen = currencies(s.port);
      s.port.queue('authorize', 'action_required');
      s.port.queue('cancel_authorization', 'error');
      const holdId = await s.hold();
      const bookingId = (await s.place(holdId)).booking.id;
      s.clock.advance({ minutes: 15 });
      const release = s.port.pause('cancel_authorization');
      const resolving = resolvePendingPayments(s.deps);
      await vi.waitFor(() => expect(s.calls('cancel_authorization')).toHaveLength(1));
      s.port.completeAction(key(bookingId, 'authorize'), 'success');
      release();
      await resolving;
      await resolvePendingPayments(s.deps);
      expect(await attemptCurrencies(s, bookingId)).toEqual([
        ['authorize', 1, 'KWD'],
        ['cancel_authorization', 1, 'KWD'],
        ['refund', 1, 'KWD'],
      ]);
      const calls = seen();
      expect(calls.some(([operation]) => operation === 'refund')).toBe(true);
      expect(calls.every(([, currency]) => currency === 'KWD')).toBe(true);
      expect(await getBooking(s.deps, bookingId)).toMatchObject({
        payment: { paidAmount: KWD_TOTAL, refundedAmount: KWD_TOTAL },
      });
    });
  },
);
