# Architecture

TheHotel is a host-neutral TypeScript library for booking hotel rooms in Japan. It owns the data
model, the booking rules and framework-neutral HTTP handlers. A site (the consumer) owns the UI,
deployment, payment adapters, mail delivery and authentication, and passes them in.

## Entry points

| Import                        | Contents                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `@gahyki/thehotel`            | domain types, `HotelError` and codes, `Clock`, settings, `createHotelDb`, `createHotelDeps`, `clientKeyFor` |
| `/dates`                      | calendar dates in Asia/Tokyo, leap years, stays, wall time to instant                                       |
| `/pricing`                    | quotes in integer yen with consumption tax                                                                  |
| `/cancellation`               | policy snapshots and what a cancellation costs                                                              |
| `/i18n`                       | locales, error messages, policy text, yen and JST formatting                                                |
| `/inventory`                  | availability, holds, the expiry sweep                                                                       |
| `/booking`                    | placing, paying for, cancelling and moving bookings through their states; public views                      |
| `/payments`                   | the `PaymentPort` the consumer implements (types only)                                                      |
| `/profiles`                   | guest input validation and guest profiles                                                                   |
| `/search`                     | property search, property detail, ratings and reviews                                                       |
| `/admin`                      | the admin guard seam, booking lists, inventory calendar and updates                                         |
| `/outbox`                     | queued booking emails and their delivery through the consumer's transport                                   |
| `/http`                       | `createBookingApi` (Request in, Response out) and `createHealthHandler`                                     |
| `/prisma-config`              | `thehotelOrmConfig` for the consumer's `prisma.config.ts`                                                   |
| `/testing`, `/testing/vitest` | fixed clock, fixtures, booking fixture, fake payment port, demo seed, per-test databases                    |

Every service takes `HotelDeps` first: `{ db, clock, settings }`; admin services and staff booking
actions take a `VerifiedAdmin` next. Nothing reads the system time, the environment or a
host-specific header directly; the client IP header is a setting (`clientIpHeader`), time is the
injected `Clock`, payments are a `PaymentPort`, mail is a `MailTransport`, admin access is an
`AdminGuard`.

## Data

The schema is the Prisma 8 contract `src/db/contract.prisma`; `src/db/contract.json` and
`contract.d.ts` are emitted from it and committed, and `migrations/` holds the planned migrations.
Amounts are integer yen (`Int`), calendar dates are Postgres `date` read as `YYYY-MM-DD` strings in
Asia/Tokyo, instants are `timestamptz`. Localized content (names, descriptions, alt text) is a
`LocalizedText` value object with all five locales, stored as `jsonb` with a shape check.

Rules the database itself enforces:

- A property's timezone is `Asia/Tokyo`; check-in and check-out are `HH:MM`, defaulting to 15:00 and 11:00.
- Tiers are ranked per property; rank 0 is the top and is Double King, and only Double King is rank 0
  (`("kind" = 'double_king') = ("rank" = 0)`, unique `(propertyId, rank)`). A room type carries its
  tier's kind through a composite foreign key, and a Double King room type has exactly two king beds.
  A tier's kind is also its cross-property class, best first `double_king > suite > deluxe >
  superior > standard`; that every property has its Double King tier and that the class never rises
  as rank goes down is checked in code (`assertTierLadder`).
- A refundable rate plan has a cancellation policy; a non-refundable one has none.
- `InventoryDay.allocated <= total`: overselling is impossible (next section).
- A `NightAllocation` has exactly one owner: a hold row has `expiresAt` and no `bookingId`, a booked
  row has `bookingId` and no `expiresAt` (`night_allocation_one_owner`). A booked night never expires.
- `Hold.clientKey` is a 64-hex SHA-256, never a raw IP, and only on an active hold.
- A booking's total is room subtotal + fees + tax; check-out is after check-in and `nights` matches;
  status timestamps match the status; refunds never exceed what was paid; currency is JPY.
- A payment attempt waiting for the guest (`requires_action`) stores its action.
- A guest profile's email is stored normalized (lower case). An erased profile has no email, phone,
  phone country, names in any script or marketing consent; an anonymized booking has no guest
  fields or special requests; a redacted message has no recipient and an empty payload, and a
  pending or sending message always has a recipient.

`Booking.priceBreakdown` is a `PriceQuote` and `policySnapshot` a `PolicySnapshot`; both carry
`version: 1`, and a new shape gets a new version. Write them with `toJsonColumn` (`src/db/json.ts`).

## Dates and time

`IsoDate` values are validated calendar dates: 29 February exists only in leap years (2028-02-29
yes, 2027-02-29 no), and all arithmetic is on day numbers, so stays across February or a year end
never produce an invalid date. A stay's nights are `checkIn` up to, not including, `checkOut`, which
must be strictly later. "Today" is the date in Asia/Tokyo (from the IANA zone, never the guest's
zone); check-in today is allowed, earlier is not. Check-in instants are the property's check-in time
on the check-in date in Asia/Tokyo, and every "hours before check-in" is measured to that instant.

## Pricing

Rates are tax-exclusive per room per night (a `RateDay` overrides one date). A quote is
room nights + fees (per stay, per room-night or per guest-night; each taxable or not) + Japan
consumption tax (default 10%, `consumptionTaxBasisPoints`) computed once on the taxable subtotal and
rounded down. `totalYen` is tax-inclusive and is the only price shown to guests.

## Cancellation

A policy is a list of windows `{ hoursBeforeCheckIn, chargeBasisPoints }`. Cancelling with `h` hours
left applies the window with the largest `hoursBeforeCheckIn <= h`; no window means 100%, and a
non-refundable rate is always 100%. The structured snapshot (`PolicySnapshot`) and the exact text the
guest saw, in the guest's language, are stored on the booking; cancellation is evaluated against the
snapshot, never the property's current policy. Charges never fall as check-in gets closer
(`validateCancellationRules`), so "free until" is one instant. The fee is
`min(floor(total × bp / 10000), paid)` and the refund is `paid - fee`: rounding favours the guest,
and a booking that was never charged costs nothing to cancel.

## Inventory and holds

One `InventoryDay` row per room type per night has `total`, `allocated` and `stopSell`. A night
without a row is not for sale. A hold creates one `NightAllocation` per night; confirming the booking
moves those rows to the booking. `allocated` always equals the rooms of the night's unreleased
allocations (`findInventoryDrift` in `/testing` checks it).

**Limits.** A hold takes at most `maxRoomsPerHold` rooms. With `clientIpHeader` set, each hold
carries `clientKey` (`clientKeyFor`: SHA-256 of the client IP; requests without the header share
one key) and one client may have at most `maxActiveHoldsPerClient` active, unexpired holds, else
`HOLD_LIMIT_REACHED` (429). So one client cannot take every last room, and its card attempts are
bounded by holds × `maxPaymentDeclines`. The key is cleared when the hold stops being active.

**Lock order.** Every transaction that writes inventory takes locks in this order and no other:

1. the client's advisory lock, `pg_advisory_xact_lock(4600, hashtext(clientKey))` (createHold only);
2. `Hold` rows, `FOR NO KEY UPDATE`, one hold per transaction (by id if ever more than one);
3. `InventoryDay` rows of one room type, `FOR NO KEY UPDATE`, in date order (`lockInventoryDays`);
4. `NightAllocation` rows, only through the statements below.

`NO KEY UPDATE` does not block the foreign-key checks of inserts that reference the row. Writers run
in `runTransaction` (`src/db/tx.ts`), which retries a deadlock (40P01) twice, as a safety net.

**Writers** (`createHold`, conversion, `releaseHold`, the sweep, `cancelBooking`, `setInventory`):

1. lock as above;
2. on the locked days release expired hold rows with one predicate-guarded statement,
   `UPDATE "NightAllocation" SET "releasedAt" = $now WHERE "inventoryDayId" = ANY($days) AND
   "releasedAt" IS NULL AND "bookingId" IS NULL AND "expiresAt" <= $now RETURNING ...`, and subtract
   the returned rooms from `allocated` (`releaseExpiredOnDays`; it never touches `Hold` rows and
   never selects ids first);
3. refuse with `INVENTORY_UNAVAILABLE` if a night is missing, stopped or has fewer than the requested
   rooms free; otherwise add the rooms to `allocated` and insert or claim the allocations.

Even if a writer skipped the lock, Postgres refuses any update that would make `allocated > total`,
so the last room cannot be sold twice. `setInventory` creates missing days with
`INSERT ... ON CONFLICT DO NOTHING`, then follows steps 1-2 before it changes `total`, and maps
`inventory_day_no_oversell` to `INVENTORY_BELOW_ALLOCATED` (`violatesConstraint`, `src/db/errors.ts`).

**Readers** (`getAvailability`, search, the admin calendar) take no locks: a night's rooms in use
are `allocated` minus the rooms of expired, unreleased hold rows (`bookingId` null), so an abandoned
cart frees its rooms the moment its hold expires, before any sweep.

**The sweep** only tidies: readers and writers already agree on what is free. `sweepExpiredHolds`
handles one hold per transaction (`FOR NO KEY UPDATE SKIP LOCKED`), releases its rows, marks it
released and clears `clientKey`. It cancels the hold's pending booking only when no payment attempt
of that booking is open or unsettled; otherwise the booking stays pending for the resolver.

## Bookings and payments

States: `pending -> confirmed | cancelled`; `confirmed -> cancelled | checked_in | no_show`;
`checked_in -> checked_out` (`BOOKING_TRANSITIONS`).

An attempt is **open** while `pending` (the call is in flight) or `requires_action` (the guest is at
the provider), and **unsettled** when `timed_out` or a retryable `failed`. A `pending` attempt younger
than `paymentAttemptStaleSeconds` is in flight: `placeBooking` and `retryPayment` throw
`PAYMENT_IN_PROGRESS` (409) and the resolver leaves it alone. Payment adapters must time out well
before that. Every attempt status change is compare-and-set (`UPDATE ... WHERE "status" = <expected>`),
so when a live request and the resolver race, one settles and the other sees it settled.

**Payment grace.** Each authorize call (a new attempt or a resend) runs, in the transaction that
marks the attempt `pending` and holds the `Hold` row lock, `expiresAt = max(expiresAt, now +
paymentGraceSeconds)` on the hold and its unreleased hold rows. If fewer rows than nights are still
unreleased, the hold already lost rooms and the call is refused with `HOLD_EXPIRED`. Readers, writers
and the sweep all go by `expiresAt`, so they agree that a payment in flight keeps its rooms.

`placeBooking` (hold -> payment -> confirm):

1. Validate the guest and `acceptTerms`; the hold must be active and unexpired; re-quote, and refuse
   with `PRICE_CHANGED` if the total moved since the hold.
2. One transaction, `Hold` row locked: if the hold already has a booking, continue as
   `retryPayment` (a double submit never creates a second booking). Otherwise a `pending` booking
   (reference from `generateBookingReference`, drawn again on a unique violation), the guest profile
   created if missing (`ensureProfileForBooking`, never overwriting one), the policy snapshot and
   text, attempt 1 `pending` with key `thehotel:<bookingId>:authorize:1`, and the payment grace.
3. `PaymentPort.authorize`, outside any transaction.
4. By outcome:
   - success: the **conversion** below, then `capture` unless the authorize reported `captured`
     (then `paidYen` is set at once and undoing it is a refund, never `cancel_authorization`).
   - action_required: the attempt becomes `requires_action` with its action; the booking stays
     pending. The guest's return (`retryPayment`, which asks `retrieve`) or the resolver settles it.
   - declined: the booking stays `pending` and the hold is kept until it expires; the guest may try
     again, with any method, as a new attempt with a new key. After `maxPaymentDeclines` declines the
     booking is cancelled and the hold released.
   - timeout or retryable error: the booking stays `pending` and the hold is kept. A retry first asks
     the provider (`retrieve`) and otherwise resends the same request with the same key, so a payment
     that did go through is never charged twice.

**Conversion** (one transaction, global lock order): lock the `Hold` row, then the stay's days with
`lockInventoryDays`; `UPDATE "NightAllocation" SET "bookingId" = $booking, "expiresAt" = NULL WHERE
"holdId" = $hold AND "releasedAt" IS NULL RETURNING "date"`. Nights missing from the result were
released by another writer after the hold expired: on those locked days release expired rows, and if
the night still has room, claim the hold's released row again (`releasedAt` null, `bookingId` set,
`expiresAt` null, `allocated` + rooms). Then mark the hold converted (clearing `clientKey`), confirm
the booking, refresh the guest profile from it (`refreshProfileFromBooking`) and queue the
confirmation email. If any night has no room, the transaction rolls back, and a second one cancels
the booking with reason `inventory_lost`, releases what the hold still has and writes a `pending`
undo attempt (`cancel_authorization`, or `refund` when captured), sent after commit.

`resolvePendingPayments` settles every unsettled attempt and every open one past
`paymentAttemptStaleSeconds`, for pending, confirmed and cancelled bookings: authorizations (a late
success goes through the conversion), captures, refunds and cancel_authorizations, each by `retrieve`
then a resend with the same key. `bookingId` limits it to one booking, so the consumer can run it
right after a response.

`cancelBooking` is staff-only for now (`CancelBookingInput.admin` is a `VerifiedAdmin`). It refuses
with `PAYMENT_IN_PROGRESS` while an attempt is open or unsettled. One transaction cancels the
booking, evaluates the stored policy at `clock.now()`, releases the nights, writes a `pending` refund
attempt for `refundYen` (or a `pending` cancel_authorization when an authorization was never
captured) and queues the cancellation email; then the port call settles that attempt. `refundedYen`
moves only on success; a timeout or retryable error is left to the resolver, and a non-retryable
error stays visible on the booking's attempts for staff. The guest self-service UI waits for
authentication.

## Guest profiles

One profile per normalized email. Because no one has proved they own the email, a booking attempt
never changes an existing profile: `placeBooking` only creates a missing one
(`INSERT ... ON CONFLICT (email) DO NOTHING`, safe for two first bookings at once), and the booking
keeps its own copy of the guest's details. Only the confirm transaction (payment succeeded) copies
details, locale, terms acceptance and marketing consent onto the profile and records the booking in
`detailsBookingId`. Stay history is derived from bookings, so until login exists it can include
bookings someone else made with the same email; a loyalty program must not award points on it
without a verified owner.

Names are kept as typed in any script, with a detected script and a Latin-script name (required
when the native name is not Latin, as on a passport). Phones are stored in E.164
(`libphonenumber-js`), with +81, +82, +86, +886 and every other country code. Marketing consent has
its timestamp, which moves only when the value changes. `eraseProfile` deletes a profile without
bookings; otherwise, in one transaction, it clears the profile's personal fields and consent,
anonymizes its bookings (guest fields and special requests, keeping amounts and dates), redacts
their emails in the outbox (pending ones are cancelled) and drops `providerResponse` from their
payment attempts; the database checks above hold it to that. A future loyalty program can key on
`GuestProfile.id`.

## Email outbox

Confirmation and cancellation emails are rows in `OutboundMessage`, written in the same transaction
as the booking change (one per kind per booking). The consumer runs `deliverPendingMessages` with its
own `render` (copy and branding) and `MailTransport`; delivery claims rows with `SKIP LOCKED`,
retries with backoff, and takes `bookingId` to deliver one booking's messages right away.

## HTTP

`createBookingApi({ deps, payments, adminGuard, basePath }).handle` takes a standard `Request` and
returns a standard `Response`, so a Next.js catch-all route handler can export it as `GET`/`POST`/...
The routes and request rules are listed on `BookingApi` in `src/http/types.ts`. Success bodies are
`{ "data": ... }`; errors are `{ "error": { "code", "message", "details" } }` with the code's HTTP
status. Codes are stable; the consumer shows `errorMessage(code, locale)` from `/i18n` (or its own
copy). Unknown errors become `INTERNAL` without their message.

- `POST` and `PUT` need `Content-Type: application/json`, else 415. A cross-site page can send only
  form or text bodies without a CORS preflight, and the API grants none, so it cannot place holds
  or bookings through visitors' browsers.
- `POST /holds` passes `clientKeyFor(request.headers, settings)`; bookings get `readClientIp`.
- Public routes return `toPublicBookingView` (no email, phone, special requests or attempts);
  the full `BookingView` is for staff and server code.

Admin access goes through `requireAdmin(guard, { headers })`, in route handlers and equally in
Server Components or Server Actions (Next's `await headers()` fits). It refuses a request whose
`Sec-Fetch-Site` is not `same-origin` or `none`; then no guard, or a guard returning `null`, means 403.
It returns a `VerifiedAdmin`, which every admin service and staff booking action takes, so calling
one without the guard is a type error. That is the one seam where real authentication plugs in
later. A guard should also check `Host` against the hosts it serves (DNS rebinding).

## Tests

`*.test.ts` are unit tests; `*.db.test.ts` need Postgres. `scripts/test-db.sh` starts a throwaway
Postgres on 127.0.0.1, applies `migrations/` to an empty database (the template) and verifies it
against the contract; the URL reaches every command through the environment, never argv. Each
`describeDb` block clones the template into its own database (`CREATE DATABASE ... TEMPLATE`), so
files run in parallel and concurrency tests can use many connections. Without `TEST_DATABASE_URL`,
DB tests fail when `CI=true` and are skipped otherwise.

Tests use `createTestClock` (fixed at 2028-02-25 10:00 JST; tests of the booking horizon also set
it to the real season, e.g. 2026-12-29), the deterministic fixtures of `/testing`,
`insertBookingFixture` (a confirmed booking written as the booking flow leaves it),
`findInventoryDrift`, `createTestAdmin`, and `createFakePaymentPort`, which honours idempotency keys,
can script declines, timeouts and actions, charge on authorize like a wallet, and hold a call in
flight (`pause`) so that a second call with the same key gets `idempotency_key_in_use`.

## Changing shared files

`src/db/contract.prisma` (and its emitted artefacts and migrations), `package.json`, the lockfile,
every `index.ts` barrel, every `types.ts`, `src/core/*`, `src/db/*`, `src/booking/public-view.ts`,
`src/testing/*` except `seed.ts`, and the files implemented in the scaffold are shared. A change to
them is requested from the maintainer with the reason and the exact diff; schema changes ship as a
new migration planned with `npx prisma migration plan --from <last migration> --name <slug>`, then
`npm run contract:check`.
