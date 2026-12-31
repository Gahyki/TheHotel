# Architecture

TheHotel is a host-neutral TypeScript library for booking and reservations, for properties in any
country. It owns the data model, the booking rules and framework-neutral HTTP handlers. A site (the
consumer) owns the UI, deployment, payment adapters, mail delivery and authentication, and passes
them in, together with its locales, payment method ids and each property's zone, currency and tax.

## The rules, in short

- **Leap years.** A date is an `IsoDate` string checked against the real calendar (`isIsoDate`:
  29 February only when `isLeapYear`). Stay arithmetic works on day numbers (`addDays`,
  `eachNight`), never on `Date` objects in some local zone, so a stay across February lists exactly
  the nights that exist (2028-02-28, 2028-02-29; 2029-02-28, 2029-03-01). Search, quotes, holds and
  the calendar parse their dates first (`parseStay`, `parseIsoDate`), so 2027-02-29 is refused with
  `DATE_INVALID` before any query. Code: `src/dates/calendar.ts`.
- **Each property's own zone.** `Property.timezone` is an IANA zone (America/New_York,
  Europe/London, Australia/Lord_Howe, Asia/Kathmandu, Asia/Tokyo, ...). "Today", the booking
  horizon, same-day check-in and every check-in instant are worked out in it, never in the guest's
  or the server's zone. When a hold is made, the property's check-in time on the check-in date in
  that zone (`localToInstant`) becomes one instant, `checkInAt`, in a `PolicySnapshot` with the zone
  and the windows. The hold keeps it, the review step shows it, and the booking stores that same
  snapshot (`Booking.policySnapshot`) with its text in the guest's language (`Booking.policyText`).
  `evaluateCancellation` measures elapsed hours from `clock.now()` to that instant, and the text
  names each deadline as a local date and time in the property's zone. Code:
  `src/dates/calendar.ts`, `src/cancellation/policy.ts`, `src/i18n/policy-text.ts`.
- **Money and tax.** Every amount is a safe integer in the minor unit of the property's ISO 4217
  currency (JPY 0 digits, USD 2, KWD 3); one currency per property, never converted. Tax is the
  property's own: a localized name, a rate in basis points, prices entered with the tax included or
  not, and a rounding rule, applied once to the taxable subtotal. With the tax included a stay costs
  exactly the entered prices, nightly x nights. Code: `src/core/money.ts`, `src/pricing/quote.ts`.
- **Inventory locking.** One `InventoryDay` row per room type and night. Every writer takes locks in
  one order (the `Hold` row it changes, if any, then the stay's days `FOR NO KEY UPDATE` in date
  order), releases expired hold rows on those days, and only then adds to `allocated`; a check makes
  Postgres refuse `allocated > total` whatever the code does. Readers take no locks and count
  expired holds as free. Code: `src/inventory/locking.ts`, `src/inventory/holds.ts`,
  `src/booking/conversion.ts`; details under "Inventory and holds".

## Entry points

| Import                        | Contents                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `@gahyki/thehotel`            | domain types, `HotelError` and codes, `Clock`, settings, `createHotelDb`, `createHotelDeps`, `clientKeyFor` |
| `/dates`                      | calendar dates, leap years, stays, time zones, a zone's wall time to an instant and back                    |
| `/client`                     | browser-safe: guest validation, `createI18n` and catalogs, money, date, time and address formatting         |
| `/pricing`                    | quotes in minor units with the property's tax, `computeTax`, ISO 4217 minor-unit helpers                    |
| `/cancellation`               | policy snapshots and what a cancellation costs                                                              |
| `/i18n`                       | the site's locales and fallback chains, catalogs, messages, policy text, money, date and address formatting |
| `/inventory`                  | availability, holds, the expiry sweep                                                                       |
| `/booking`                    | placing, paying for, cancelling and moving bookings through their states; public views                      |
| `/payments`                   | the `PaymentPort` the consumer implements (types only)                                                      |
| `/profiles`                   | guest input validation and guest profiles                                                                   |
| `/search`                     | property list, search, property detail with nearby places, availability calendar, ratings and reviews       |
| `/admin`                      | the admin guard seam, booking lists, inventory calendar and updates                                         |
| `/outbox`                     | queued booking emails and their delivery through the consumer's transport                                   |
| `/http`                       | `createBookingApi` (Request in, Response out) and `createHealthHandler`                                     |
| `/prisma-config`              | `thehotelOrmConfig` for the consumer's `prisma.config.ts`                                                   |
| `/testing`, `/testing/vitest` | fixed clock, fixtures and content inserters, booking fixture, hold expiry, fake payment port, demo seed     |

Every service takes `HotelDeps` first: `{ db, clock, settings }`; admin services and staff booking
actions take a `VerifiedAdmin` next. Nothing reads the system time, the environment or a
host-specific header directly; the client IP header and the key that hashes it are settings
(`clientIpHeader`, `clientKeySecret`), time is the injected `Clock`, payments are a `PaymentPort`,
mail is a `MailTransport`, admin access is an `AdminGuard`, and the site learns of writes through
the API's `onChange` hook. Facts about a particular host (which header it sets, how often it runs
scheduled jobs) belong to the site, not to these settings.

## Data

The schema is the Prisma 8 contract `src/db/contract.prisma`; `src/db/contract.json` and
`contract.d.ts` are emitted from it and committed, and `migrations/` holds the planned migrations.
Amounts are integers in minor units (`int8`, read as a JavaScript number and kept within
`Number.MAX_SAFE_INTEGER`) of the property's currency; a booking and each payment attempt store the
currency they are in. Calendar dates are Postgres `date` read as `YYYY-MM-DD` strings local to the
property's zone; instants are `timestamptz`. Localized content (names, descriptions, alt text, tax
names, address forms) is `LocalizedText`: a `jsonb` object of strings keyed by BCP 47 tag (`en`,
`ja`, `zh-CN`, `de-CH`, ...), with at least one entry. A text needs no entry for every locale of a
site; the fallback chain finds one (below).

Rules the database itself enforces:

- A property's `timezone` has the shape of an IANA name (letters, `/`, `_`, `+`, `-`; no offsets
  such as `+09:00`); that Intl knows it is checked in code (`parseTimeZone`) by the fixtures and
  `buildPolicySnapshot`. A stored zone Intl does not know (a typo such as `America/NewYork`) is a
  server fault: search leaves that property out and answers for the others (as it leaves out a plan
  with bad rules), and what needs its dates alone (the calendar, its detail with a stay, a hold)
  fails with a 500. `currency` is three capital letters, `countryCode` an ISO 3166-1
  alpha-2 code, `taxBasisPoints` 0 to 10,000, latitude and longitude on the globe, `addressLine1`
  not empty, and `postalCode` (optional) letters, digits, spaces and hyphens. Check-in and check-out
  are `HH:MM`, defaulting to 15:00 and 11:00.
- Every `LocalizedText` column is an object of strings whose keys look like BCP 47 tags, and every
  stored locale (guest, booking, policy, message, review) looks like one too (`*_text`, `*_locale`
  checks). Which locales a site offers is a setting, not a schema rule.
- A property is in an `Area` of a `Region` (composite foreign key on `region`, `area`); both are
  keyed by their URL code (`^[a-z][a-z0-9-]*$`) and carry a localized name and a sort order.
  `NearbyPlace` rows (beach, supermarket, ...) have a localized name, coordinates, and 1 to 600
  minutes by a `mode`; both `kind` and `mode` are the site's ids (`^[a-z][a-z0-9_]{0,31}$`:
  `on_foot`, `drive`, `transit`, `cycle`, `boat`, ...), which it names and draws itself.
- Each property has its own tier ladder: rank 0 is its top tier, one tier per rank (unique
  `(propertyId, rank)`, `rank >= 0`), and the property names every tier itself (localized `name`,
  e.g. Sky Suite > Garden Suite > Studio Suite). A room type's tier belongs to the
  room type's own property (foreign key on `(tierId, propertyId)`), so a property never borrows
  another's ladder. A tier also has a class (`kind`), best first `suite > deluxe > superior >
  standard`, which guests never see; it only lets search compare tiers of different properties. Any
  class may be on top. That ranks run 0, 1, 2, ... without gaps and that the class never rises as
  rank goes down is checked in code (`assertTierLadder`, run by `insertPropertyFixture`).
- No bed mix is tied to a tier: a tier is only a rank, a class and the property's name for it.
- A refundable rate plan has a cancellation policy; a non-refundable one has none.
- `InventoryDay.allocated <= total`: overselling is impossible (next section).
- A `NightAllocation` has exactly one owner: a hold row has `expiresAt` and no `bookingId`, a booked
  row has `bookingId` and no `expiresAt` (`night_allocation_one_owner`). A booked night never expires.
- `Hold.clientKey` is a 64-hex HMAC-SHA256, never a raw IP, and only on an active hold.
- A booking's total is room subtotal + fees, plus the tax when `taxIncluded` is false (when it is
  true the tax is already in the subtotal and fees, and `taxAmount <= total`); check-out is after
  check-in and `nights` matches; status timestamps match the status; refunds never exceed what was
  paid; `currency` is three capital letters, and `paymentMethod` (like `PaymentAttempt.method`) is
  a method id (`^[a-z][a-z0-9_-]{0,31}$`). A
  cancelled booking, and only a cancelled one, has `cancelledAt`, `cancelledBy` and a
  `cancellationCode` (`attempts_exhausted`, `hold_expired`, `hold_released`, `inventory_lost`,
  `provider_error`, `staff_cancelled`); `cancellationReason` is staff's free-text note.
- A payment attempt waiting for the guest (`requires_action`) stores its action. Only a `failed`
  attempt may be `retryable`. Only an authorize stores `providerReturn` (a JSON object) and
  `paymentToken`.
- A guest profile's `nameScript` is an ISO 15924 code (`^[A-Z][a-z]{3}$`).
- A guest profile's email is stored normalized (lower case, an internationalized domain in its
  ASCII form, so `bücher.de` and `xn--bcher-kva.de` are one guest). An erased profile has no email,
  phone, phone country, names in any script or marketing consent; an anonymized booking has no guest
  fields, special requests, marketing consent or staff's cancellation note; a redacted message has
  no recipient and an empty payload, and a pending or sending message always has a recipient.

`Booking.priceBreakdown` is a `PriceQuote` (`version: 2`), `Booking.policySnapshot` and
`Hold.policySnapshot` are `PolicySnapshot`s (`version: 1`, with the property's zone) and
`OutboundMessage.payload` is a `BookingMessagePayload` (`version: 2`); a new shape gets a new
version, and a migration moves stored rows to it. Write them with `toJsonColumn` (`src/db/json.ts`).
A quote's fee lines carry the fee's localized `name` and its tax line the tax's, so a review page or
an email can name each line without another lookup.

## Browser-safe code

`/client` (and `/dates`) are the only entries a site may import at runtime from browser code. Its
import graph reaches no database code, no `node:` module and no driver; `src/client/client.test.ts`
walks it and fails otherwise. So these files and their private helpers stay browser-safe:
`src/profiles/validation.ts`, `src/i18n/{i18n,catalog,format,locale}.ts` and the catalogs,
`src/core/{errors,types,money}.ts` and `src/dates/*`. Everything else (the store, the services,
`clientKeyFor` with `node:crypto`) is server code. `package.json` declares `"sideEffects": false`,
so bundlers drop what a page does not use.

## Dates and time

`IsoDate` values are validated calendar dates: 29 February exists only in leap years (2028-02-29
yes, 2027-02-29 no), and all arithmetic is on day numbers, so stays across February or a year end
never produce an invalid date. A stay's nights are `checkIn` up to, not including, `checkOut`, which
must be strictly later. Nights are counted by calendar date, so a night across a daylight-saving
change is still one night however many hours it has.

"Today" is the date in the property's zone at `clock.now()` (`todayInZone`), never the guest's or
the server's zone; check-in today is allowed, earlier is not, and the booking horizon
(`bookingHorizonDays`) counts from that today. So at the same instant one property may still take
check-in for a date that another, west or east of it, already counts as past or not yet open. Search
checks each property against its own today. A check-in instant is the property's check-in time on
the check-in date in its zone (`localToInstant(date, time, zone)`); `instantToLocal` goes back.

**Daylight saving.** A wall time that a change skips (02:30 on the day New York springs forward)
moves forward by the length of the gap (03:30 EDT); a wall time that occurs twice (01:30 on the day
it falls back) is the earlier of the two (01:30 EDT). This is Temporal's `disambiguation:
'compatible'` and what `Date` does in a local zone; the tests check it against a Temporal
implementation on every quarter hour of change days. Cancellation windows are elapsed hours before
that instant, not wall-clock hours: 48 hours before 15:00 EDT on the Monday after a spring change is
14:00 EST on the Saturday, and the policy text says so. Odd offsets and shifts (Asia/Kathmandu at
UTC+5:45, Australia/Lord_Howe's half-hour daylight saving) follow the same rule.

`nextLeapDay(from)` is the first 29 February on or after a date; the demo seed puts its leap-year
stays there when that day is inside the booking horizon of every property (2028-02-29 today; after
it, 2032-02-29 only from September 2030 with the default 540 days).

## Pricing

All of a property's amounts are integers in the minor unit of its `currency`, by ISO 4217
(`minorUnitDigits`: JPY and KRW 0, USD and EUR 2, KWD and BHD 3); `isCurrencyCode` takes the codes
Intl knows except the units of account XDR and XSU, which are not money a guest pays (Intl already
leaves out metals and funds codes). `formatMoney(amount, currency, locale)` shows one, a whole
amount of a currency people write without decimals (IDR, HUF) without them; `toDecimalString`
gives `"12.34"`. Nothing converts between currencies: a booking, its quote, its
payments and its refund are all in the property's currency when it was booked (`Booking.currency`).

Rates are per room per night (a `RateDay` overrides one date), entered as the property enters
prices. A quote is room nights + fees (per stay, per room-night or per guest-night; each taxable or
not) and the property's tax: `taxName` (localized), `taxBasisPoints`, `pricesIncludeTax` and
`taxRounding`. The tax is worked out once on the taxable subtotal (room nights and taxable fees), in
integers (`computeTax`):

- prices exclude the tax: tax = taxable x bp / 10,000, and `total` = room subtotal + fees + tax;
- prices include the tax: tax = taxable x bp / (10,000 + bp), the part of the entered price that is
  tax, and `total` = room subtotal + fees. Two nights at 130.00 EUR with 20% included cost exactly
  260.00, of which 43.33 is tax.

`taxRounding` rounds that one division to the minor unit: `floor` (down), `half_up` (a half rounds
up) or `ceil` (up); the property chooses, as its tax authority asks. Because the tax is rounded once and, when included, never added,
an inclusive price never drifts by a minor unit however the nights add up. A fee that is not
taxable (a local levy, say) is added as entered and carries no tax either way. `total` is what the
guest pays. How prices are shown is the site's choice: with the tax (`total`), or before it and
"plus tax" (`roomSubtotal` + `feeTotal`, then the tax line) where prices exclude it; `taxIncluded`
says which way the property enters them.

## Cancellation

A policy is a list of windows `{ hoursBeforeCheckIn, chargeBasisPoints }`. Cancelling with `h` hours
left applies the window with the largest `hoursBeforeCheckIn <= h`; no window means 100%, and a
non-refundable rate is always 100%. The structured snapshot (`PolicySnapshot`) is taken when the
hold is made, so a rule or check-in time changed while the guest reviews does not reach their
booking; the booking stores that snapshot and its exact text in the guest's language (each deadline
as a date and time in the property's zone, never as hours before check-in), and
cancellation is evaluated against it, never the property's current policy. Stored rules that break
these rules are a server fault: search leaves that plan out, and a hold on it fails with a 500.
Charges never fall as check-in gets closer (`validateCancellationRules`), so "free until" is one
instant. The fee is `min(floor(total × bp / 10000), paid)` in minor units and the refund is
`paid - fee`: rounding favours the guest, and a booking that was never charged costs nothing to
cancel.

## Inventory and holds

One `InventoryDay` row per room type per night has `total`, `allocated` and `stopSell`. A night
without a row is not for sale. A hold creates one `NightAllocation` per night; confirming the booking
moves those rows to the booking. `allocated` always equals the rooms of the night's unreleased
allocations (`findInventoryDrift` in `/testing` checks it).

**Limits.** A hold takes at most `maxRoomsPerHold` rooms. With `clientIpHeader` set, each hold
carries `clientKey` and one client may have at most `maxActiveHoldsPerClient` (default 3) active,
unexpired holds, else `HOLD_LIMIT_REACHED` (429). So one client cannot take every last room, and its
card attempts are bounded by holds × `maxPaymentDeclines`. The client is its IPv4 address (also when
written IPv4-mapped, `::ffff:a.b.c.d`) or its IPv6 /64, since one client usually has a whole /64 to
rotate through. `clientKeyFor` is an HMAC-SHA256 of that network keyed by `clientKeySecret`
(required, 32 characters or more, whenever `clientIpHeader` is set: `resolveSettings` refuses
otherwise), so a stored key cannot be turned back into the IP by hashing every address. Requests
without the header share one key. The key is cleared when the hold stops being active; changing the
secret only resets the cap for holds already open.

**Lock order.** Every transaction that writes inventory takes locks in this order and no other:

1. the client's advisory lock, `pg_advisory_xact_lock(4600, hashtext(clientKey))` (createHold only);
2. `Hold` rows, `FOR NO KEY UPDATE`, one hold per transaction (by id if ever more than one);
3. `InventoryDay` rows of one room type, `FOR NO KEY UPDATE`, in date order (`lockInventoryDays`);
4. `NightAllocation` rows, only through the statements below.

`GuestProfile` rows sit outside this order on purpose: booking takes the profile `FOR KEY SHARE`
before the days, the conversion takes it `FOR NO KEY UPDATE` after them, and these two never
conflict; erasure takes it `FOR UPDATE` after the bookings' `Hold` rows and never locks days. A
change to a stronger lock on either booking path has to fit this order first.

`NO KEY UPDATE` does not block the foreign-key checks of inserts that reference the row. Writers run
in `runTransaction` (`src/db/tx.ts`), which retries a deadlock (40P01) twice, as a safety net.

**Writers** (`createHold`, conversion, `releaseHold`, the sweep, `cancelBooking`, `setInventory`):

1. lock as above;
2. on the locked days release expired hold rows with one predicate-guarded statement,
   `UPDATE "NightAllocation" SET "releasedAt" = $now WHERE "inventoryDayId" = ANY($days) AND
   "releasedAt" IS NULL AND "bookingId" IS NULL AND "expiresAt" <= $now RETURNING ...`, and subtract
   the returned rooms from `allocated` (`releaseExpiredOnDays`; it never touches `Hold` rows and
   never selects ids first). `allocated` changes in one statement per distinct amount, not one per
   night, so the locks are held for the same few round trips whatever the stay's length;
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
released and clears `clientKey`. It cancels the hold's pending booking (`hold_expired`) only when no
payment attempt of that booking is open or unsettled; otherwise the booking stays pending for the
resolver, which ends an abandoned action (below). Each call tidies at most `limit` holds
(default 100), oldest expiry first; a job that runs rarely calls it again while a call used its
whole limit. `releaseHold` gives a hold back at once and cancels its pending booking
(`hold_released`).

## Bookings and payments

States: `pending -> confirmed | cancelled`; `confirmed -> cancelled | checked_in | no_show`;
`checked_in -> checked_out` (`BOOKING_TRANSITIONS`).

An attempt is **open** while `pending` (the call is in flight) or `requires_action` (the guest is at
the provider), and **unsettled** when `timed_out` or `failed` with `retryable` set. A `pending` attempt younger
than `paymentAttemptStaleSeconds` is in flight: `placeBooking` and `retryPayment` throw
`PAYMENT_IN_PROGRESS` (409) and the resolver leaves it alone. Payment adapters must time out well
before that. Every attempt status change is compare-and-set (`UPDATE ... WHERE "status" = <expected>`),
so when a live request and the resolver race, one settles and the other sees it settled.

**Payment grace.** Each authorize call (a new attempt or a resend) runs, in the transaction that
marks the attempt `pending` and holds the `Hold` row lock, `expiresAt = max(expiresAt, min(now +
paymentGraceSeconds, paymentDeadline))` on the hold and its unreleased hold rows. The booking's
`paymentDeadline` is fixed when it is placed: `holdMinutes` plus `paymentGraceSeconds` after it. So
a payment that keeps timing out or failing with a retryable error (an outage, a refused API key)
keeps the rooms out of sale that long at most, however often the resolver resends it. If fewer rows
than nights are still unreleased, the hold already lost rooms, or the deadline would leave the
call less than `paymentAttemptStaleSeconds` (the longest it may stay in flight), the call is not
made; nothing can then pay for the booking, so it is cancelled (`hold_expired`) and the answer is
`failed` with that reason, the same answer every later retry gets (a resent attempt the provider
never saw ends `failed` with `hold_expired`; one it may have taken stays unsettled until
`retrieve` answers, a late success is undone, and each look-up that decides nothing moves its
`requestedAt`). Readers, writers and the sweep all go by `expiresAt`, so they agree that a payment
in flight keeps its rooms. `resolveSettings` refuses a
`paymentAttemptStaleSeconds` above `paymentGraceSeconds`, so an authorize from a crashed request
keeps its rooms until it may be sent again.

`placeBooking` (hold -> payment -> confirm):

1. Validate the guest and `acceptTerms`.
2. One transaction, `Hold` row locked: if the hold already has a booking, continue as
   `retryPayment` without a payment, before any other check (a double submit never creates a second
   booking, a resent request gets the booking's answer, and neither starts another attempt).
   Otherwise the hold must be active and unexpired; re-quote, and if the total (or its currency)
   moved since the hold, up or down,
   release the hold (reason `price_changed`: it can never be booked at the price it was made at, so
   its rooms and the client's hold slot come back) and refuse with `PRICE_CHANGED`, again for a
   resend. `getHold` shows `priceChanged` on such a hold before the guest types their details, so
   the site can send them back to choose again. Then a `pending` booking
   (reference from `generateBookingReference`, drawn again on a unique violation), the guest profile
   created if missing (`ensureProfileForBooking`, never overwriting one), the hold's policy snapshot
   and its text, the `paymentDeadline` and the payment description (`settings.paymentDescription`,
   else the property's name in the default locale and the dates; every send of every attempt
   carries the same), attempt 1 `pending` with key `thehotel:<bookingId>:authorize:1` and the
   payment token, and the payment grace.
3. `PaymentPort.authorize`, outside any transaction.
4. By outcome:
   - success: the **conversion** below, then `capture` unless the authorize reported `captured`
     (then `paidAmount` is set at once and undoing it is a refund, never `cancel_authorization`).
     A success for another `amount` or `currency` than the attempt asked for (an adapter's unit
     bug, a partial approval) is never kept: the booking is cancelled (`provider_error`), the
     attempt keeps `errorCode` `amount_mismatch`, and the payment is undone. A capture or refund
     success for another amount keeps that `errorCode` too, and `paidAmount` or `refundedAmount`
     moves by the amount it reports when that is money in the booking's currency (a refund never
     past `paidAmount`), else by the attempt's.
   - action_required: the attempt becomes `requires_action` with its action; the booking stays
     pending. The guest's return (`retryPayment`, which asks `retrieve`) or the resolver settles it.
   - declined: the booking stays `pending` and the hold is kept until `payBefore`; the guest may
     try again, with any method, as a new attempt with a new key: `retryPayment` with a `payment`
     whose token is not the declined attempt's (that token again is a resent request and gets the
     decline back, as does a retry without `payment`). After `maxPaymentDeclines` declines the
     booking is cancelled (`attempts_exhausted`) and the hold released. The `declined` and
     `pending` answers carry `payBefore`: the hold's expiry, or `paymentAttemptStaleSeconds` before
     the `paymentDeadline` when that is sooner, the last moment a new attempt or resend is sure to
     be sent (`action_required` carries the hold's expiry). A payment grace may have kept the hold
     to the deadline for the call; once it is declined nothing is in flight, so the transaction
     that records the decline (Hold row, then the hold's days) ends the hold and its unreleased
     rows by `payBefore`, and its rooms are back on sale from then, even when the decline came
     after it. A `pending` answer keeps the hold to its expiry, which a resend sent by `payBefore`
     needs while in flight.
   - timeout or retryable error: the booking stays `pending` and the hold is kept. A retry first asks
     the provider (`retrieve`) and otherwise resends the same request (key, method, amount and the
     token stored with the attempt), so a payment that did go through is never charged twice.
   - non-retryable error: the booking is cancelled (`provider_error`) and the hold released. An
     adapter answers this only when the provider certainly did not and will not do it; an unknown
     outcome is a `timeout` or a retryable error (`PaymentFailed.retryable`).

**Retries are idempotent.** `retryPayment`, and `placeBooking` on a hold that already has a booking,
answer from the booking's state once its payment is settled: `confirmed` (also for `checked_in`,
`checked_out`, `no_show`) returns `{ outcome: 'confirmed', booking }`, and `cancelled` returns
`{ outcome: 'failed', reason }` with the booking's `cancellationCode`, with no port call. So a guest
whose success response was lost, or who comes back from a wallet after the resolver or another tab
settled the payment, gets the same answer as the first time. A declined booking answers its
decline the same way to a resent request, so a lost "declined" response never costs an attempt.

**Provider returns.** `retrieve` gets the attempt's `providerReference` (for an authorize, what the
provider last answered; for capture, cancel_authorization and refund, the payment they act on until
the provider answers with its own), `method`, `amount` and `currency`, and for an authorize the
`providerReturn` the guest came back with. `retryPayment({ providerReturn })` (the body of
`POST /bookings/:id/payment`) stores it on the open attempt first when none is stored, so the
resolver passes it too; an empty one is no return. Another return replaces the stored one only
when `retrieve`, asked with the stored one in that request, still answers `action_required`: the
stored one cannot finish the action (a junk return posted first, or a provider's link back that
finished nothing). The new one is then looked up itself, before the hold's expiry is looked at,
so a guest who approves after it still confirms while the rooms are free. When the lookup with the
stored one fails (`timeout` or `error`) the stored one stays, so a reload or a request from anyone
who has the booking id does not push out a return that may still finish the payment. The
replacement is a compare-and-set on the stored return as well: of two returns replacing the same
one, one wins. A redirect flow that needs an approval call (a wallet whose return carries an
approval token) makes it in `retrieve`, idempotently; a flow that looks payments up by its own id
uses `providerReference`. Only a `success`, a `declined` or an `action_required` from `retrieve` is
the provider's record (null: it never saw the key). A lookup that fails (`timeout` or `error`, even
a non-retryable one such as a refused API key) is never taken as the answer: the attempt is sent
again with its key, whose own answer decides, and an open action waits for its hold to end.

**Abandoned actions.** A `requires_action` authorize whose hold has expired, and that `retrieve`
still reports as `action_required`, is ended by the resolver (or by `retryPayment`, which then
answers `failed`): one transaction (Hold, then days) marks the attempt `failed` (`action_expired`,
not retryable), cancels the booking (actor `system`, `hold_expired`), releases the hold and its
nights, and writes a `pending` `cancel_authorization` for the attempt's reference; then
`cancelAuthorization` expires the provider session. The same happens when the lookup itself failed
once the hold has expired: the cancel then decides. If that cancel does not succeed because the
guest finished just in time, `retrieve` on the authorize key decides: a success is a late success
on a cancelled booking and is undone like an `inventory_lost` one (a refund when captured, a new
`cancel_authorization` otherwise), and a decline or no record ends it. Each look-up that decides
nothing moves the authorize's `requestedAt`, so these attempts wait behind the others in the
resolver's queue. So no pending booking waits forever for a guest who left.

**Conversion** (one transaction, global lock order): lock the `Hold` row, then the stay's days with
`lockInventoryDays`; `UPDATE "NightAllocation" SET "bookingId" = $booking, "expiresAt" = NULL WHERE
"holdId" = $hold AND "releasedAt" IS NULL RETURNING "date"`. Nights missing from the result were
released by another writer after the hold expired: on those locked days release expired rows, and if
the night still has room, claim the hold's released row again (`releasedAt` null, `bookingId` set,
`expiresAt` null, `allocated` + rooms). Then mark the hold converted (clearing `clientKey`), confirm
the booking, refresh the guest profile from it (`refreshProfileFromBooking`) and queue the
confirmation email. If any night has no room, the conversion's savepoint rolls back, and the same
transaction cancels the booking with reason `inventory_lost`, releases what the hold still has and
writes a `pending` undo attempt (`cancel_authorization`, or `refund` when captured), sent after
commit.

`resolvePendingPayments` settles every unsettled attempt and every open one past
`paymentAttemptStaleSeconds`, for pending, confirmed and cancelled bookings: authorizations (a late
success goes through the conversion), captures, refunds and cancel_authorizations, each by
`retrieve` then a resend with the same key. It takes the attempts that waited longest
(`requestedAt`) first, at most `limit` (default 50) per run. `bookingId` limits it to one booking,
so the consumer can run it right after a response. An attempt whose settling throws (an adapter that
rejects, a bug) is counted in `failed`, moves behind the others (its `requestedAt`) and is passed
to `onError`, and the run goes on with the others; when the call that rejected was for another
attempt (the capture or undo a late success sends), that attempt is the one named and moved. So
`requestedAt` is the last send, or the last time the resolver moved the attempt back in its queue;
it is also part of every attempt compare-and-set, and a guest's wallet return is stored after
reading the attempt again under the lock, so a move in the queue never loses it.

In a guest or staff request (`placeBooking`, `retryPayment`, `cancelBooking`), whose own write has
committed by the time the port is called, an adapter that rejects counts as a retryable error
(`adapter_rejected`): the attempt stays unsettled, the request answers from the booking (so the
HTTP route returns normally and `onChange` runs), and the resolver takes the attempt up, reporting
it to `onError` if it rejects again.

A booking that is no longer pending but still has an authorize open or unsettled (its lookups keep
failing, so nobody knows whether the guest paid) has `paymentAttention` in the admin list, and its
guest's profile cannot be erased until `retrieve` decides it. Capture, refund and
cancel_authorization requests carry the attempt's `method`, like authorize and retrieve, so each
reaches the adapter of the method it was paid with.

`cancelBooking` is staff-only for now (`CancelBookingInput.admin` is a `VerifiedAdmin`). It refuses
with `PAYMENT_IN_PROGRESS` while an attempt is open or unsettled. One transaction cancels the
booking (`staff_cancelled`, with staff's note as `cancellationReason`, dropped once the guest was
erased), evaluates the stored policy at `clock.now()`, releases the nights, writes a `pending`
refund attempt for the evaluation's `refund` (or a `pending` cancel_authorization when an
authorization was never captured) and, for a confirmed booking, queues the cancellation email; then
the port call settles that attempt. `refundedAmount` moves only on success; a timeout or retryable
error is left to the resolver, and a non-retryable error stays visible on the booking's attempts for
staff. The admin booking list flags it (`paymentAttention`): no payment is open or unsettled, yet a
kept booking is paid less than its total (its capture failed), a cancelled one got back less than
it is owed, or a cancelled one still has an authorization that no `cancel_authorization` released
(the guest's money stays reserved until it lapses at the provider); and any booking whose provider
reported an authorize, capture or refund for another amount or currency (`amount_mismatch`), even
once undone, since the adapter or the payment needs checking. The fee is a share of what was paid,
so cancelling an authorization that was never captured costs nothing in any window. A no-show and a
check-out keep every night of the stay allocated (the stay is charged in full); to sell nights
again, staff cancel instead. The guest self-service UI waits for authentication.

## Guest profiles

One profile per normalized email. Because no one has proved they own the email, a booking attempt
never changes an existing profile: `placeBooking` only creates a missing one
(`INSERT ... ON CONFLICT (email) DO NOTHING`, safe for two first bookings at once), and the booking
keeps its own copy of the guest's details. `ensureProfileForBooking` holds the profile row `FOR KEY
SHARE` until that transaction ends, so an erasure waits for the booking; when an erasure got there
first, the booking gets a new profile. The booking also stores the marketing choice made at
checkout. Only the confirm transaction (payment succeeded) copies the booking's details, locale,
terms acceptance and marketing consent onto the profile and records the booking in
`detailsBookingId`, also when the payment settles in a later request; it never writes to an erased
profile. That consent is as unverified as the email: someone who books with another person's
address sets or clears that person's consent. Before marketing email goes out, the site confirms
the address (for example a link the recipient clicks), since anti-spam laws in many countries ask
for the recipient's own opt-in. Stay history is derived from the bookings
that were ever confirmed (`confirmedAt` set), latest check-in first, so until login exists it can
include bookings someone else made with the same email; a loyalty program must not award points on
it without a verified owner.

Names are kept as typed in any script, trimmed, at most 100 characters, with a letter and no control
or invisible formatting character and no `<` or `>`, with the ISO 15924 code of their script
(`detectNameScript`: `Latn`, `Cyrl`, `Arab`, `Hang`, ...; `Jpan`, `Kore`, `Hrkt` or `Hanb` for the
mixes ISO 15924 names, `Zyyy` for any other). The site's `settings.guestNames` decides the rest:
`latinForm` `'optional'` (the default) keeps a Latin-script form when the guest gives one, and
`'required'` asks one for each name part not in Latin script (for a site whose guests must match a
passport); `familyName` `'required'` (the default), or `'optional'` so that a guest with one name
books with the given name alone. A part in Latin script is its own Latin form; the payment customer
name takes each part's Latin form where there is one, else the part as typed. Emails and phone digits typed
full-width are folded. Phones are stored in E.164 (`libphonenumber-js`), with every country code;
a number with an extension or of no country (+800 ...) is refused. A guest's locale must be one of
the site's (`settings.i18n.locales`, in any letter case) and is stored canonical.
`validateGuestInput` reports each issue at `guest.<field>`, as in the body of `POST /bookings`.
Marketing consent has its timestamp, which moves only when the value changes. `eraseProfile` deletes
a profile without bookings; otherwise, in one transaction, it clears the profile's personal fields
and consent, anonymizes its bookings (guest fields, special requests, marketing consent and staff's
cancellation note, keeping amounts and dates), redacts their emails in the outbox (recipient,
payload and last error; pending ones are cancelled) and drops `providerResponse`, `providerReturn`,
`errorMessage`, `action` and `paymentToken` from their payment attempts. The database checks above
hold the profile and the bookings to that, also against later writes (a staff note given afterwards
is dropped). Payment attempts have no such check; a refund or cancel settled later stores no
provider text for an anonymized booking. It locks the bookings' `Hold` rows first (as booking
writers do), then the profile `FOR UPDATE`, then the messages and attempts, and refuses with
`CONFLICT` (`details.reason`) while a booking is pending, an email is sending or an attempt is open
or unsettled. A future loyalty program can key on `GuestProfile.id`.

## Search and property content

`listProperties(deps, { region?, area? })` needs no dates: active properties with their region and
area names, coordinates, cover photo (the property photo, not a room's, with the lowest
`sortOrder`) and rating, plus one rating over all of them, for a home page, a map or a region
select. `searchProperties` needs a stay and returns only properties with free rooms.
`getPropertyDetail` adds tiers, room types, amenities, photos and `nearby` places, and live offers
when a stay is given, once the stay is bookable in the property's own zone. An offer is `scarce` only from real inventory: some of the room type's rooms
for the stay are taken (it has fewer free than the fewest any night of the stay has for sale) and
`availableRooms` is at or below `scarcityThreshold`, so a one-room listing that is free never is.

Search's `minTier` is a tier id (`TierView.id`), "this tier or better" (`tierAtLeast`): in that
tier's own property, the tier and those ranked above it; in every other property, the tiers whose
class is the chosen tier's class or better. So a site with one building offers its own tier names
and gets exactly its ladder, and once buildings with other ladders exist the same choice reaches
them through the classes their tiers were given. An id that names no tier is `VALIDATION_FAILED`
(`minTier`). Ranks alone cannot compare ladders of different lengths, and tier codes need not be
shared, so neither is used across properties. `getPropertyCalendar` reports, per night of a range of
up to 92 nights (from the property's own today), the room types open for an occupancy and the lowest
nightly "from" price (before fees) as the property enters it, `fromNightly`, with the tax on it
beside it, `fromNightlyTax`, and `taxIncluded`: where prices exclude the tax, a site shows
`fromNightly` "plus tax" or `fromNightly + fromNightlyTax`; where they include it, `fromNightly` is
already the price with the tax. A date picker can grey out sold-out nights: nights are open up to
the end of a longest stay (`maxStayNights`) that checks in on the last check-in day, and
`checkInAllowed` marks the nights a stay may start on. Search hits and property views carry the
property's `timezone` and `currency`, and the detail its structured `address`, `tax` and `fees` (so
a site that must advertise prices with mandatory fees in them can add them to a from-price). A
property whose stored zone or currency Intl does not know is left out of search. Ratings are always
computed from stored reviews; `includesSamples` says when sample reviews are among them.

## Email outbox

Confirmation and cancellation emails are rows in `OutboundMessage`, written in the same transaction
as the booking change (one per kind per booking). The confirmation is queued by the conversion and
the cancellation by `cancelBooking` for a booking that was confirmed; a pending booking that ends
(declines, expiry, a lost night, or staff cancelling or releasing it) sends none, since the guest
never had a confirmation. The payload is already in the guest's language, including each price line
(fee and tax names too), carries the booking's `currency`, the property's `timezone` and
`taxIncluded`, and its check-in time is the booking's own (from its policy snapshot). Its one-line
`propertyAddress`, fixed when the message is queued, is the property's address form for the guest's
locale (`addressForms`) when it has one, else the site's `settings.formatPropertyAddress(address,
locale)`, else `formatAddress` in `DEFAULT_ADDRESS_ORDER`, a neutral order and not any country's. A
site gives each property a form for every language it emails in, or passes the formatter with each
country's order. The greeting name is family name first, with no
space, only for a name whose letters are all Han, kana or Hangul (山田はなこ as well as 山田太郎); staff see
names in the same order (`writesFamilyNameFirst`). The consumer runs `deliverPendingMessages` with
its own `render` (copy and branding) and `MailTransport`; delivery claims rows with `SKIP LOCKED`,
retries with backoff, and takes `bookingId` to deliver one booking's messages right away.

## Languages

A site lists its locales in `settings.i18n` (`I18nSettings`): BCP 47 tags, a `defaultLocale` among
them, optional `fallbacks` and optional `messages`. `createI18n(settings)` (or `i18nFor(settings)`
on the server) gives the lookups; the same object works in the browser.

- **Chains.** Text and messages for a locale come from, in order: the locale, its configured
  fallbacks (with their parents), its own parents (`zh-Hant-TW` then `zh-Hant`; `de-CH` then `de`),
  the default locale and its parents, then `en`. A parent never crosses a script, so `zh-TW` never
  falls to Simplified text. `localize(text, locale)` also takes a key of the same language and
  script (`zh-HK` finds `zh-TW`) before the default's, and the first entry when nothing else fits.
- **Catalogs.** TheHotel ships error, decline and policy messages for `en`, `ja`, `zh-Hans`
  (serving `zh-CN`, `zh-SG`), `zh-Hant` (`zh-TW`, `zh-HK`) and `ko`. A site may list any other
  locale: missing messages come along the chain. `messages` replaces or adds any message for any
  locale (`CatalogOverride`), including the policy sentences and time zone labels.
- **Matching.** `match(tag)` maps a requested tag to a site locale by its chain, then by language
  and script; `negotiate(acceptLanguage)` does it for a header (by q, then order). An unknown
  locale gets the default.
- **Dates and times.** `formatDate`, `formatTime` and `formatDateTime` write them as each locale
  does by default (Intl: "3:00 PM" in `en`, "15:00" in `ja`). `dateTime` in the settings gives
  Intl options over those defaults, for every locale (`date`, `time`) and for a locale and its
  regional forms (`locales`), e.g. `{ time: { hour: '2-digit', hourCycle: 'h23' } }` for "00:00"
  and "15:00" everywhere; a zone of their own is refused, since the formatters take the zone, and
  so are options that leave out the year, month, day, hour or minute, which every deadline needs,
  or write the month as one letter (`month: 'narrow'`).
  The I18n's `formatDate`, `formatDateParts`, `formatTime` and `formatDateTime` apply them, and so
  does the policy text, so the stored text follows the site's rule. A local time the zone shows
  twice (the hour repeated when clocks go back) is written with its offset ("1:30 AM GMT-4"), so
  it names one instant.
- **Policy text** is written in the first language of the guest's chain that has policy copy (a
  site locale without copy reads it in that language throughout, dates too), every sentence from
  that language: a site's policy copy for a language TheHotel ships none for must give all seven
  sentences (`validateI18nSettings` refuses it otherwise); `Booking.policyLocale` stores that
  language. Each deadline is a local date and time in the property's zone, written by
  `i18n.formatDateTime`, a charge is a percent as that language writes one (`Intl.NumberFormat`:
  "50%", "50 %", "%50"), and the closing line (or any sentence, with `{zone}`) names the zone by
  `timeZoneLabel(zone, locale, at)` at the booking's check-in: the catalog's
  `timeZones` entry in the text's own language and script when the site gave one (a Korean text
  never takes the Japanese label), else Intl's generic name in it at that instant ("Eastern
  Time", "Western European Time" for Lisbon, which was on Central European time in 1970, "GMT+12:00"
  for Etc/GMT-12, whose IANA name has the inverted sign), else the IANA name. It never prints a
  fixed abbreviation.

## Addresses

A property's address is structured and country-neutral (`PostalAddress`): `countryCode`,
`postalCode`, `administrativeArea`, `locality`, `addressLine1`, `addressLine2`, plus optional
localized whole-address forms (`addressForms`, a `LocalizedText`, for example a romanized form for
`en`). `formatAddress(address, { order, separator, locale })` joins the parts in the order given;
the default (`DEFAULT_ADDRESS_ORDER`) is lines, locality, area, postal code. Each country's own
order and punctuation is the site's to pass.

## Payment methods

Method ids are the site's: `settings.paymentMethods` lists them (`card`, `qr_wallet`, ... matching
`PAYMENT_METHOD_ID`, no duplicates), `placeBooking` and `retryPayment` refuse any other with
`VALIDATION_FAILED` at `payment.method`, and the `PaymentPort` receives the id as given. The port's
requests carry `amount` (minor units) and `currency`; TheHotel never converts either.

## HTTP

`createBookingApi({ deps, payments, adminGuard, guestAccess, basePath, onChange, onError }).handle`
takes a standard `Request` and returns a standard `Response`, so a Next.js catch-all route handler
can export it as `GET`/`POST`/... The routes and request rules are listed on `BookingApi` in
`src/http/types.ts`. Success bodies are `{ "data": ... }`; errors are `{ "error": { "code",
"message", "details" } }` with the code's HTTP status. Codes are stable; the consumer shows
`i18n.errorMessage(code, locale)` (or its own copy), and the API's own `message` is that text in the
request's locale: `?locale=` when it matches a site locale, else the best match for
`Accept-Language`, else the site's default (it reads the header's first 16 entries). Unknown errors
become `INTERNAL`, with that code's text in the request's locale and no details; the site's
`onError(error, request)` is told each one first, since the response shows nothing of it. An unknown
path answers 404 `NOT_FOUND` and a wrong method 405 `METHOD_NOT_ALLOWED` with `Allow`; they concern
the route, not the domain, so they are not `ErrorCode`s. `POST /holds` answers 201; a JSON body is
at most 64 KiB of UTF-8.

- `POST` and `PUT` need `Content-Type: application/json`, else 415. A cross-site page can send only
  form or text bodies without a CORS preflight, and the API grants none, so it cannot place holds
  or bookings through visitors' browsers.
- `POST /holds` passes `clientKeyFor(request.headers, settings)`; bookings get `readClientIp`.
- Public routes return `toPublicBookingView` (no email, phone, special requests, attempts or
  staff's cancellation note); the full `BookingView` is for staff and server code. Anyone with a
  booking or hold id could call them, so the routes that name one ask the site's required
  `guestAccess(access, request)` after the route matched; false answers 404 as for an unknown id.
  The site binds them to the booking browser with a cookie (`docs/consuming.md`). `access.purpose`
  says what the request does; a wallet return (`return`: a non-empty `providerReturn` and no
  `payment`) starts no attempt and replaces a stored return only when that one cannot finish the
  action, so a site can let it in from the other browser a wallet may send the guest back to.
- A path matches one spelling only: no empty segment, fixed segments never percent-encoded (only
  parameters are decoded), else 404.
- `POST /bookings` and `POST /bookings/:id/payment` are idempotent (above); the latter takes
  `{ payment?, providerReturn? }`, where `providerReturn` is the provider's return query as string
  pairs (at most 20; names up to 64, values up to 2,048 characters). A `payment.token` is at most
  2,048 characters.
- After each successful write the API awaits `onChange(event, request)` with
  `{ type: 'hold_created', holdId }`, `{ type: 'hold_released', holdId }` or
  `{ type: 'booking_changed', bookingId, holdId }` (placing, paying, every admin booking action),
  before it returns the response. The site schedules its after-response work there (Next's
  `after()`), or binds a cookie. The write has already committed, so a throw from the hook is
  ignored and never changes the response.

Admin access goes through `requireAdmin(guard, { headers })`, in route handlers and equally in
Server Components or Server Actions (Next's `await headers()` fits). It refuses a request whose
`Sec-Fetch-Site` is not `same-origin` or `none`; then no guard, or a guard returning `null`, means 403.
It returns a `VerifiedAdmin`, which every admin service and staff booking action takes, so calling
one without the guard is a type error. That is the one seam where real authentication plugs in
later. A guard should also check `Host` against the hosts it serves (DNS rebinding).

## Tests

`*.test.ts` are unit tests; `*.db.test.ts` need Postgres. `src/e2e/` holds the cross-module
tests: one guest journey through the public entry points (search to erasure), the HTTP handlers
over the demo seed, and one named test per core guarantee (`guarantees.db.test.ts`: leap year,
same-day booking on either side of the UTC date, check-out after check-in, the last room,
cancellation windows in the property's zone and across a daylight-saving change, hold expiry,
payment outcomes, the site's languages).

Both projects run with `TZ=America/Los_Angeles` (`vitest.config.ts`): west of UTC, code that
reads a date or a time in the process's zone instead of the property's shows the day before.

`scripts/test-db.sh` starts a throwaway Postgres on 127.0.0.1, applies `migrations/` to an empty
database (the template) and verifies it against the contract; the URL reaches every command
through the environment, never argv. Each `describeDb` block clones the template into its own
database (`CREATE DATABASE ... TEMPLATE`), so files run in parallel and concurrency tests can use
many connections. Without `TEST_DATABASE_URL`, DB tests fail when `CI=true` and are skipped
otherwise.

Tests use `createTestClock` (fixed at 2028-02-24 22:00Z, which is already 10:00 on the 25th in the
fixtures' default zone `Etc/GMT-12`, a fixed UTC+12 chosen only so that the local date runs ahead of
the UTC date and code that reads a date in UTC fails; tests of the booking horizon also set it to
the real season, e.g. 2026-12-29), the deterministic fixtures of `/testing` (USD and an arbitrary
10% added on top, half rounded up, by default; any zone, currency, tax and address by option), `insertBookingFixture` (a confirmed booking written as the booking flow leaves it),
`findInventoryDrift`, `createTestAdmin`, `expireHoldNow` (ends a hold's time at once, so a hold
expiry test need not wait out `holdMinutes`), and `createFakePaymentPort`, which honours idempotency
keys, can script declines, timeouts and actions, charge on authorize like a wallet, hold a call in
flight (`pause`) so that a second call with the same key gets `idempotency_key_in_use`, and records
every `retrieve` request.

A whole site seeds through the same layer: `buildPropertyFixture` (names, check-in and check-out
times, regions and areas, the tier ladder top first with each tier's class and name, room types with
any bed mix, two doubles in every tier by default), `insertPropertyFixture` (one statement per
table; a shared region or area is created once), `insertAmenities`, `insertPropertyContent` (amenity
links, photos, reviews, nearby places, rate days), batched `insertInventory` (many ranges, 1,000
nights per statement) and `insertBookingFixture`. The demo seed (`seedDemoData`) is built from them:
three invented properties in three zones and currencies (Example Bay Suites, America/New_York, USD,
sales tax added on top, texts in English and Spanish; Example Fells Lodge, Europe/London, GBP, VAT
included, a deluxe-class top tier, English only; Example Isle Villas, Asia/Tokyo, JPY, tax included
and rounded up, 20% charged from booking until 10 days before check-in, English and Japanese), each
with its own ladder. It takes the site's `i18n` and `paymentMethods`: its invented guests (from
Mexico, Russia, Egypt, Japan and the United States) book in the site locale nearest their own
language, else the site's default, and pay with the site's methods in turn. A site's own seed uses
the builders the same way.
