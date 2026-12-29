# Architecture

TheHotel is a host-neutral TypeScript library for booking hotel rooms in Japan. It owns the data
model, the booking rules and framework-neutral HTTP handlers. A site (the consumer) owns the UI,
deployment, payment adapters, mail delivery and authentication, and passes them in.

## Entry points

| Import                        | Contents                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------- |
| `@gahyki/thehotel`            | domain types, `HotelError` and codes, `Clock`, settings, `createHotelDb`, `createHotelDeps` |
| `/dates`                      | calendar dates in Asia/Tokyo, leap years, stays, wall time to instant                       |
| `/pricing`                    | quotes in integer yen with consumption tax                                                  |
| `/cancellation`               | policy snapshots and what a cancellation costs                                              |
| `/i18n`                       | locales, error messages, policy text, yen and JST formatting                                |
| `/inventory`                  | availability, holds, the expiry sweep                                                       |
| `/booking`                    | placing, paying for, cancelling and moving bookings through their states                    |
| `/payments`                   | the `PaymentPort` the consumer implements (types only)                                      |
| `/profiles`                   | guest input validation and guest profiles                                                   |
| `/search`                     | property search, property detail, ratings and reviews                                       |
| `/admin`                      | the admin guard seam, booking lists, inventory calendar and updates                         |
| `/outbox`                     | queued booking emails and their delivery through the consumer's transport                   |
| `/http`                       | `createBookingApi` (Request in, Response out) and `createHealthHandler`                     |
| `/prisma-config`              | `thehotelOrmConfig` for the consumer's `prisma.config.ts`                                   |
| `/testing`, `/testing/vitest` | fixed clock, fixtures, demo seed, per-test databases                                        |

Every service takes `HotelDeps` first: `{ db, clock, settings }`. Nothing reads the system time, the
environment or a host-specific header directly; the client IP header is a setting
(`clientIpHeader`), time is the injected `Clock`, payments are a `PaymentPort`, mail is a
`MailTransport`, admin access is an `AdminGuard`.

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
  That every property has its Double King tier is checked in code (`assertTierLadder`).
- A refundable rate plan has a cancellation policy; a non-refundable one has none.
- `InventoryDay.allocated <= total`: overselling is impossible (next section).
- A booking's total is room subtotal + fees + tax; check-out is after check-in and `nights` matches;
  status timestamps match the status; refunds never exceed what was paid; currency is JPY.
- A guest profile's email is stored normalized (lower case); an erased profile holds no personal data.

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
snapshot, never the property's current policy. Fees round down, so rounding favours the guest.

## Inventory and holds

One `InventoryDay` row per room type per night has `total`, `allocated` and `stopSell`. A night
without a row is not for sale. A hold creates one `NightAllocation` per night; confirming the booking
moves those rows to the booking.

Writers follow one protocol, inside one transaction:

1. `SELECT ... FOR NO KEY UPDATE` the stay's `InventoryDay` rows for the room type, in date order
   (`lockInventoryDays`). Every writer takes the locks in the same order, so writers never deadlock;
   `NO KEY UPDATE` does not block the foreign-key checks of allocation inserts.
2. On those locked days, release expired hold allocations (set `releasedAt`, subtract their rooms from
   `allocated`).
3. Refuse with `INVENTORY_UNAVAILABLE` if a night is missing, stopped or has fewer than the requested
   rooms free; otherwise add the rooms to `allocated` and insert the allocations.

Even if a writer skipped the lock, Postgres refuses any update that would make `allocated > total`,
so the last room cannot be sold twice. Readers (`getAvailability`, search) take no locks: a night's
rooms in use are `allocated` minus the rooms of expired, unreleased holds, so an abandoned cart
frees its rooms the moment its hold expires, before any sweep. `sweepExpiredHolds` releases expired
holds in batches (`FOR UPDATE SKIP LOCKED`), cancels their pending bookings and gives the rooms back.

## Bookings and payments

States: `pending -> confirmed | cancelled`; `confirmed -> cancelled | checked_in | no_show`;
`checked_in -> checked_out` (`BOOKING_TRANSITIONS`).

`placeBooking` (hold -> payment -> confirm):

1. Validate the guest and `acceptTerms`; the hold must be active and unexpired; re-quote, and refuse
   with `PRICE_CHANGED` if the total moved since the hold.
2. One transaction: a `pending` booking, the guest profile upserted by email, the policy snapshot and
   text, and a `PaymentAttempt` with key `thehotel:<bookingId>:authorize:<attemptNo>`.
3. `PaymentPort.authorize`, outside any transaction.
4. By outcome:
   - success: one transaction converts the hold (allocations move to the booking), confirms the
     booking and queues the confirmation email; then `capture`.
   - declined: the booking stays `pending` and the hold is kept until its original expiry (never
     extended); the guest may try again, with any method, as a new attempt with a new key. After
     `maxPaymentDeclines` declines the booking is cancelled and the hold released.
   - timeout or retryable error: the booking stays `pending` and the hold is kept. `retryPayment`
     first asks the provider (`retrieve`) and otherwise resends the same request with the same
     key, so a payment that did go through is never charged twice.
5. A second `placeBooking` for the same hold acts as `retryPayment`; it never creates a second booking.

`sweepExpiredHolds` skips holds whose booking has an unsettled attempt; `resolvePendingPayments`
settles those first (and retries failed captures). A late success whose rooms are gone is cancelled
at the provider and the booking cancelled with reason `inventory_lost`.

`cancelBooking` evaluates the stored policy at `clock.now()`, refunds `paid - fee` through the port,
releases the nights and queues the cancellation email. It is callable by the admin side; the guest
self-service UI waits for authentication.

## Guest profiles

One profile per normalized email, upserted at booking. Names are kept as typed in any script, with a
detected script and a Latin-script name (required when the native name is not Latin, as on a
passport). Phones are stored in E.164 (`libphonenumber-js`), with +81, +82, +86, +886 and every
other country code. Preferred locale, marketing consent with its timestamp, and terms acceptance are
recorded. Stay history is derived from bookings. `eraseProfile` deletes a profile without bookings,
or anonymizes it and the guest details on its bookings, keeping amounts and dates. A future loyalty
program can key on `GuestProfile.id`.

## Email outbox

Confirmation and cancellation emails are rows in `OutboundMessage`, written in the same transaction
as the booking change (one per kind per booking). The consumer runs `deliverPendingMessages` with its
own `render` (copy and branding) and `MailTransport`; delivery claims rows with `SKIP LOCKED` and
retries with backoff.

## HTTP

`createBookingApi({ deps, payments, adminGuard, basePath }).handle` takes a standard `Request` and
returns a standard `Response`, so a Next.js catch-all route handler can export it as `GET`/`POST`/...
The routes are listed on `BookingApi` in `src/http/types.ts`. Success bodies are `{ "data": ... }`;
errors are `{ "error": { "code", "message", "details" } }` with the code's HTTP status. Codes are
stable; the consumer shows `errorMessage(code, locale)` from `/i18n` (or its own copy). Unknown errors
become `INTERNAL` without their message.

Admin routes call the `AdminGuard`; no guard, or a guard returning `null`, means 403. That is the one
seam where real authentication plugs in later.

## Tests

`*.test.ts` are unit tests; `*.db.test.ts` need Postgres. `scripts/test-db.sh` starts a throwaway
Postgres on 127.0.0.1, applies `migrations/` to an empty database (the template) and verifies it
against the contract. Each `describeDb` block clones the template into its own database
(`CREATE DATABASE ... TEMPLATE`), so files run in parallel and concurrency tests can use many
connections. Without `TEST_DATABASE_URL`, DB tests fail when `CI=true` and are skipped otherwise.
Tests use `createTestClock` (fixed at 2028-02-25 10:00 JST), the deterministic fixtures of `/testing`,
and `createFakePaymentPort`, which honours idempotency keys and can script declines and timeouts.

## Changing shared files

`src/db/contract.prisma` (and its emitted artefacts and migrations), `package.json`, the lockfile,
every `index.ts` barrel, every `types.ts`, `src/core/*` and the files implemented in the scaffold are
shared. A change to them is requested from the maintainer with the reason and the exact diff; schema
changes ship as a new migration planned with `npx prisma migration plan --from <last migration> --name <slug>`,
then `npm run contract:check`.
