# Consuming TheHotel

How a site (for example a Next.js app on a serverless host with Neon) installs and runs TheHotel.
Facts about the site's host (which header carries the client IP, how often scheduled jobs may run,
regions) are the site's to check in its host's documentation; nothing here assumes them.

## Install

TheHotel is not published to a registry. Depend on it as an npm git dependency pinned to a commit:

```json
"dependencies": {
  "@gahyki/thehotel": "git+https://github.com/Gahyki/TheHotel.git#<64-hex commit>",
  "@prisma/orm-family-sql": "^8.0.1",
  "@prisma/orm-framework": "^8.0.1",
  "@prisma/orm-postgres": "^8.0.1",
  "@prisma/orm-target-postgres": "^8.0.1",
  "@prisma/orm-toolchain": "^8.0.1",
  "pg": "^8.23.1"
},
"devDependencies": {
  "@types/pg": "^8.23.1",
  "prisma": "^8.0.1"
}
```

The repository uses SHA-256 object IDs; npm 11 installs a 64-hex commit from it. The Prisma packages
and `pg` are peer dependencies: the site lists them so there is exactly one copy of each (Prisma
refuses values made by another copy of itself).

## What the site gets: a prebuilt dist

On install npm clones the commit, installs TheHotel's dev dependencies and runs its `prepare` script,
which compiles `src/` to `dist/` (JavaScript, `.d.ts`). The site imports plain ESM JavaScript, so it
needs no `transpilePackages`, and the same build works in Next.js, Vitest, Node scripts and any
other host. TheHotel is never compiled with the site's `tsconfig`.

## Prisma 8: nothing to generate

Prisma 8 has no generated client. TheHotel's contract (`src/db/contract.prisma`) and its emitted
artefacts (`contract.json`, `contract.d.ts`) ship inside the package, and the library builds its own
typed client from them: the site calls `createHotelDb({ url })` once per process and never runs a
generate step for TheHotel's tables. TheHotel regenerates and commits the artefacts itself
(`npm run contract:emit`; CI fails if they are stale).

## prisma.config.ts

The site's `prisma.config.ts` points the Prisma CLI at TheHotel's contract and migrations inside the
installed package:

```ts
import 'dotenv/config';
import { thehotelOrmConfig } from '@gahyki/thehotel/prisma-config';
import { definePrismaConfig } from 'prisma/config';

export default definePrismaConfig({
  orm: thehotelOrmConfig({ connection: process.env.DATABASE_URL }),
});
```

TheHotel's tables are then the application's contract space. The schema changes only by upgrading
the pinned commit.

## Commands

Prisma 8 removed `prisma db push` (it fails with `CLI.V7_COMMAND`). Its replacement is `db update`:

| Purpose                                    | Command                                  |
| ------------------------------------------ | ---------------------------------------- |
| local or preview database, no history kept | `npx prisma db update --no-advance-ref`  |
| production (e.g. Neon), migrations         | `npx prisma db migrate --no-advance-ref` |
| check a database against the contract      | `npx prisma db verify`                   |

`--no-advance-ref` keeps the CLI from writing a dev ref file into `node_modules`. So the site's
first-run line is:

```sh
npm install && npx prisma db update --no-advance-ref && npm run seed && npm run dev
```

where `npm run seed` runs the site's own seed script (below). Reviews a seed writes are sample
content (`source: 'sample'`): replace them with real, verified reviews before going live.

## Configuring a site: zones, money, tax, languages, payment methods

Each **property** carries its own rules, as columns (`buildPropertyFixture`'s `property` option in a
seed, or an admin tool of the site's):

- `timezone`: an IANA zone. The property's dates, "today", check-in instants and cancellation
  deadlines are in it.
- `currency`: ISO 4217. Every rate, fee and total of the property is an integer in its minor unit.
- `taxName`, `taxBasisPoints`, `pricesIncludeTax`, `taxRounding`: the tax's localized name, its rate
  (1000 = 10%), whether entered prices include it, and how it rounds (`floor`, `half_up`, `ceil`).
- `countryCode`, `postalCode`, `administrativeArea`, `locality`, `addressLine1`, `addressLine2`,
  `addressForms`: the structured address and optional localized one-line forms.

A fee row's `taxable` says whether the tax applies to it. Rates and fees are entered as the
property shows prices: with `pricesIncludeTax`, a 130.00 EUR night (13000) costs 130.00 and two
cost 260.00. `getPropertyDetail` lists the fees (`PropertyDetail.fees`), so a site in a market
that wants advertised prices to include mandatory fees can add them to a calendar from-price.

TheHotel has no write service for property content yet: to change a property's zone, currency,
tax, address, tiers, rates or policies later, a site's admin tool updates those tables with
`db.orm` (and inventory with `setInventory`). The database checks only their shape, so run the
checks the builders run first: `isTimeZone` (from `/dates`; a zone Intl does not know leaves the
property out of search), `isCurrencyCode`, `assertTierLadder` and `validateCancellationRules`. An
open hold whose total or currency moves answers `PRICE_CHANGED` when booked; bookings keep what they
were booked at.

The **site** passes its languages and payment method ids in the settings, once, to
`createHotelDeps`; the same `i18n` object configures the browser (`createI18n` from `/client`):

```ts
const i18n = {
  locales: ['en', 'fr', 'de-CH'],
  defaultLocale: 'en',
  fallbacks: { 'de-CH': ['fr'] }, // optional: tried before de-CH's own parents
  messages: {
    // optional: add or replace any message, for any locale
    fr: { errors: { HOLD_EXPIRED: 'Votre réservation provisoire a expiré.' } },
    en: { timeZones: { 'Europe/Zurich': 'Swiss time' } },
  },
  dateTime: { time: { hour: '2-digit', hourCycle: 'h23' } }, // optional: 24-hour clock everywhere
} satisfies I18nSettings;
export const hotel = createHotelDeps({
  db,
  settings: { i18n, paymentMethods: ['card', 'bank_transfer'], clientIpHeader, clientKeySecret },
});
```

A locale with no shipped catalog (fr above) gets its messages and policy text from its chain, here
English; a site supplies `messages.fr` to translate them. Policy copy (`messages.fr.policy`) for a
language TheHotel ships none for needs all seven sentences (`createI18n` throws otherwise), since
the stored text never mixes two languages; in a shipped language (`en-GB`, `zh-HK`) one sentence may
be replaced. Dates and times follow `dateTime`: Intl options over the formatters' defaults (`date`:
weekday, year, month, day; `time`: hour, minute), for every locale and, under `locales`, for one
locale and its regional forms (`en` covers `en-GB`). Without it each locale writes them its own way
("3:00 PM" in `en`, "15:00" in `ja`). The options must keep the year, month, day, hour and minute
(`{ time: { minute: undefined } }` for "3 PM" is refused), and the month in more than one letter
(`month: 'narrow'` is refused: "M" is March or May): the stored policy deadlines need each.
Format with the I18n (`i18n.formatDate`, `formatDateParts`, `formatTime`, `formatDateTime`) to
follow it; the policy text TheHotel stores does, and writes a time its zone shows twice (clocks
going back) with the offset, "1:30 AM GMT-4". A policy sentence may put the zone's label after a
deadline, `'Free cancellation until {until} ({zone}).'`, as the closing sentence does. Guests can
only choose a listed locale (`validateGuestInput` refuses another at `guest.locale`), and the HTTP
API answers in `?locale=`, else `Accept-Language`, else the default. Methods not in `paymentMethods`
are refused at `payment.method`; the `PaymentPort` maps each id to its provider. `paymentMethods`
has no default: `createHotelDeps` throws when it lists none, so a missing setting fails at startup,
not at checkout.

Guests' names follow `settings.guestNames` (pass the same rules to `validateGuestInput` in the
browser): `latinForm` `'optional'` by default, `'required'` for a site whose guests must also give
each name part in Latin script (to match a passport, say); `familyName` `'required'` by default,
`'optional'` to let a guest with one name book. A property's emails take its `addressForms` entry
for the guest's language, else `settings.formatPropertyAddress(address, locale)` when the site sets
it, else `formatAddress` in a neutral order; give one or the other for each country your properties
are in, since the payload's address is fixed when the email is queued.

Example: a property in Japan (Asia/Tokyo, yen, 10% consumption tax included in shown prices,
labelled in Japanese and English):

```ts
buildPropertyFixture({
  n: 1,
  slug: 'my-stay',
  property: {
    timezone: 'Asia/Tokyo',
    currency: 'JPY', // 0 minor-unit digits: 12_000 is 12,000 yen
    taxName: { en: 'Consumption tax', ja: '消費税' },
    taxBasisPoints: 1000,
    pricesIncludeTax: true,
    taxRounding: 'floor',
    countryCode: 'JP',
    postalCode: '000-0000',
    administrativeArea: '見本県',
    locality: '見本市',
    addressLine1: '見本1-2-3',
    addressLine2: null,
    addressForms: { en: '1-2-3 Mihon, Mihon City, Mihon Prefecture 000-0000' },
  },
});
const i18n = {
  locales: ['ja', 'en', 'zh-CN', 'zh-TW', 'ko'],
  defaultLocale: 'ja',
  messages: {
    ja: { timeZones: { 'Asia/Tokyo': '日本時間' } },
    en: { timeZones: { 'Asia/Tokyo': 'Japan time (JST)' } },
  },
};
// Guests must give their names in Latin script too, as on their passports.
const guestNames = { latinForm: 'required', familyName: 'required' } as const;
```

(The address is invented.) A Japanese address reads largest part first; pass that order to
`formatAddress` (`order: ['postalCode', 'administrativeArea', 'locality', 'addressLine1',
'addressLine2']`, `separator: ' '`), in `settings.formatPropertyAddress` for emails, or use the
`addressForms` entry. A `timeZones` label serves its own language and script only: here the
Korean and Chinese texts name the zone by Intl ("일본 표준시", "日本标准时间"), as every text does
without a label ("Japan Standard Time", "日本標準時").

## Seeding

A seed is plain Node code against `@gahyki/thehotel/testing`, run once on an empty database.
Either call `seedDemoData(db, { clock, i18n, paymentMethods, bookingHorizonDays })` for TheHotel's
generic demo, with the same `i18n` and `paymentMethods` as the site's settings (its invented guests
book in the site locale nearest their own language, else the default, and pay with the site's
methods in turn; it throws without a method), or (as a branded site does) build your own data with
the same builders and inserters, never writing TheHotel's tables through `db.orm` directly:

```ts
import { createHotelDb, systemClock } from '@gahyki/thehotel';
import { addDays, todayInZone } from '@gahyki/thehotel/dates';
import {
  buildPropertyFixture,
  findInventoryDrift,
  insertAmenities,
  insertInventory,
  insertPropertyContent,
  insertPropertyFixture,
} from '@gahyki/thehotel/testing';

const db = createHotelDb({ url: process.env.DATABASE_URL });
const timezone = 'America/New_York';
const today = todayInZone(systemClock.now(), timezone);
const fixture = buildPropertyFixture({
  n: 1,
  slug: 'my-stay',
  region: { code: 'north-coast', name: northCoastName },
  area: { code: 'harbor', name: harborName },
  property: {
    name,
    tagline,
    description,
    checkInTime: '15:00',
    checkOutTime: '11:00',
    timezone,
    currency: 'USD',
    taxName: { en: 'Sales tax' },
    taxBasisPoints: 875,
    pricesIncludeTax: false,
    taxRounding: 'half_up',
    ...address, // countryCode, postalCode, administrativeArea, locality, addressLine1, ...
  },
  // The property's own ladder, top first; kind is the class search compares across properties.
  tiers: [
    { code: 'tower-suite', kind: 'suite', name: towerSuiteName },
    { code: 'garden-room', kind: 'deluxe', name: gardenRoomName },
  ],
  // Give every bed kind: one left out takes the fixture's default (two doubles, nothing else).
  roomTypes: {
    'tower-suite': {
      kingBeds: 0,
      queenBeds: 1,
      doubleBeds: 2,
      singleBeds: 0,
      sofaBeds: 1,
      maxGuests: 7,
    },
  },
});
await db.transaction(async (tx) => {
  await insertPropertyFixture(tx, fixture);
  await insertAmenities(tx, amenities);
  await insertPropertyContent(tx, {
    propertyId: fixture.property.id,
    amenityCodes,
    photos,
    reviews,
    nearby,
    rateDays,
  });
  await insertInventory(
    tx,
    fixture.roomTypes.map((room) => ({
      roomTypeId: room.id,
      from: today,
      to: addDays(today, 541),
      total: 3,
    })),
  );
});
// fully booked nights: insertBookingFixture with quotes from quoteRatePlan
if ((await findInventoryDrift(db)).length > 0) throw new Error('inventory drift');
```

Each property's inventory starts at its own today (`todayInZone`). `insertInventory` takes many
ranges and writes 1,000 nights per statement, so a year and a half of
ten room types is a handful of round trips. Fixture ids come from `fixtureId(kind, n)`; pass ids
made the same way for photos, reviews and nearby places, and the same seed gives the same rows.
`expireHoldNow(db, holdId, now)` ends a hold at once for an end-to-end hold-expiry test. For
leap-year scenarios use `nextLeapDay(today)`: stays across it are bookable
only while it is inside `bookingHorizonDays` (default 540, about 18 months). From 2026-12-29 that is
2028-02-29; after that day the next one, 2032-02-29, comes inside the horizon only in September
2030, and `seedDemoData` reports `leapDay: null` until then. A site that lowers the horizon loses
those stays until closer to the date. The demo has three invented properties in three zones and
currencies (America/New_York USD with texts in English and Spanish, Europe/London GBP in English,
Asia/Tokyo JPY in English and Japanese); a locale of the site without them reads them along its
fallback chain. The returned `DemoSeed` lists
each property's own today (`todayByProperty`), its `bookings`, the `fullyBooked` stays (one property
is sold out entirely) and a bookable `leapStay`, for end-to-end tests.

## Room tiers and the minimum tier

Each property names its own tiers. Show guests `i18n.localize(tier.name, locale)` (a `TierView` on
every offer, room type and hold); the top tier is the one with `rank` 0, whatever it is called. A
tier's `kind` is a class for comparing properties, not a label. To search "this tier or better",
pass the chosen tier's id as `minTier` (`GET /search?...&minTier=<tier id>`): its own property keeps
that tier and the ones above it, other properties keep tiers of the same class or better. A site
with one property can offer that property's tiers by name; give the tiers of later properties
classes that line up with it.

Upgrading from a commit before property-named tiers: the migration gives a tier of the former class
`double_king` the class `suite` and keeps its name and rank, and drops `RoomType.tierKind`. A seed
passes `tiers` (top first) to `buildPropertyFixture` instead of `lowerTiers` and `topTierName`.

## Mounting the handlers in Next.js

```ts
// lib/hotel.ts — module scope, one client per process
import { createHotelDb, createHotelDeps } from '@gahyki/thehotel';
import { settings } from '@/lib/hotel-settings'; // i18n, paymentMethods, clientIpHeader, ...
export const hotel = createHotelDeps({
  db: createHotelDb({ url: process.env.DATABASE_URL }),
  settings,
});

// app/api/hotel/[...path]/route.ts
import { createBookingApi } from '@gahyki/thehotel/http';
import { after } from 'next/server';
import { hotel } from '@/lib/hotel';
import { adminGuard } from '@/admin/guard';
import { paymentsFor } from '@/payments';
import { settleBooking } from '@/lib/settle';
const api = createBookingApi({
  deps: hotel,
  payments: paymentsFor,
  basePath: '/api/hotel',
  adminGuard,
  guestAccess, // below
  onChange: (event) => {
    if (event.type === 'booking_changed') after(() => settleBooking(event.bookingId));
  },
});
export const dynamic = 'force-dynamic';
export const GET = api.handle;
export const POST = api.handle;
export const PUT = api.handle;
export const DELETE = api.handle;
```

`createHotelDb` accepts a missing URL, because Next evaluates route modules during `next build`; the
first query fails instead. Settings are checked when the deps are built, so with `clientIpHeader`
set, `clientKeySecret` must be in the build environment too. Single handlers such as
`createHealthHandler(hotel)` can be mounted on their own routes the same way.

`onChange` is awaited after every successful write (`hold_created`, `hold_released`,
`booking_changed` with the booking and hold ids) and before the response goes out, so it can
schedule work with `after()` or set a cookie (for example to bind a confirmation page to the
browser that booked). It is not called for reads or refused requests, and a throw from it is
ignored, because the write has already committed: handle your own errors there.

`onError(error, request)` is told every error the API answers 500 `INTERNAL` for (a database
outage, a bug, a `guestAccess` or `payments` factory that throws) before the response goes out;
the response says nothing of the cause, so log or report it there. A throw from it is ignored.
`createHealthHandler(hotel, { onError })` takes the same hook.

`POST /bookings` (same `holdId`) and `POST /bookings/:id/payment` are idempotent: once the payment is
settled they answer `confirmed` or `failed` from the booking, so "Check again" after a lost
response, or a return from a wallet after another tab finished, shows the real result. After a
decline, a new attempt comes only from `POST /bookings/:id/payment` with a `payment` whose token is
new; the same body again, an empty body, or `POST /bookings` again answers the decline. A
tokenless method (a wallet) cannot be told apart, so a resent wallet retry starts a new session.

The public routes take a hold or booking id and nothing else. The id travels in wallet return URLs
(browser history, provider logs), and with it anyone could read the booking's names and dates,
release a pending booking's hold or use up its declines. So `createBookingApi` requires
`guestAccess`: after the route matched and its body was checked, and before anything is loaded, it
is asked about `GET` and `DELETE /holds/:id` and `POST /bookings` (`kind: 'hold'`, the body's
`holdId`) and `POST /bookings/:id/payment` (`kind: 'booking'`), with the id in lower case and the
request's `purpose`: `read`, `release`, `book`, `pay`, or `return` for a payment request that
carries a non-empty `providerReturn` and no `payment`. False answers 404 `HOLD_NOT_FOUND` or
`BOOKING_NOT_FOUND`, as for an id that does not exist. Bind them to the browser that booked with an
HttpOnly cookie that `onChange` fills:

```ts
const guestAccess = async ({ id, purpose }: GuestAccess) =>
  purpose === 'return' || (await ownedIds()).includes(id);
// and in createBookingApi's onChange:
onChange: async (event) => {
  // Only the browser that has the hold gains its booking, so a return elsewhere gains nothing.
  if (event.type === 'hold_created' || (await ownedIds()).includes(event.holdId)) {
    await rememberIds(event);
  }
  if (event.type === 'booking_changed') after(() => settleBooking(event.bookingId));
},
```

where `rememberIds(event)` adds the event's hold and booking ids to a signed (or encrypted)
HttpOnly, `Secure`, `SameSite=Lax` cookie (Next's `cookies()` may set one in a Route Handler) and
`ownedIds()` reads them back.

A wallet may bring the guest back in another browser: a QR code scanned on a phone, or a wallet app
that opens the system browser instead of the one the guest paid in. That browser has no cookie. A
`return` starts no attempt, so it cannot use up declines, and releases nothing the resolver would
keep: it stores the provider's return on an open action that has none yet and settles the open
attempt as the resolver would. A later return replaces the stored one only when `retrieve`, asked
with the stored one, still answers `action_required` (that return cannot finish the payment); one
whose lookup failed stays. So a reload, or a junk return from anyone with the booking id, does not
push out a return that may still finish the payment, and a junk return stored first gives way to
the next one, even once the hold has expired. The check above therefore lets it in from any
browser. Its answer still holds the booking (names, reference, hold id): leave those out for a
browser whose cookie lacks the booking, in a wrapper around `api.handle`. With a cookie-only check
instead, such a return answers 404, the provider's return is never stored, a wallet that needs it
to approve never does, and the booking is cancelled (`hold_expired`) when the hold expires.
Anything the site answers itself in front of `api.handle`, for example from `findBooking`, skips
`guestAccess`: check there too.

Because the library asks after its own route match, every spelling of a path that reaches a
handler is checked; paths also match one spelling only (no empty segment, no percent-encoded fixed
segment, else 404), so a site's own checks on the raw pathname see the same paths the router does.
`() => true` turns the binding off: tests only.

## Browser code

Client components import TheHotel at runtime only from `@gahyki/thehotel/client` and
`@gahyki/thehotel/dates`; everything else is `import type`. `/client` has `validateGuestInput`,
`detectNameScript`, `normalizeEmail`, `normalizePhone`, `createI18n` (messages, `localize`, locale
matching, policy copy, the site's date and time formatters) and the shipped catalogs, `formatMoney`,
`formatDate`, `formatDateParts`, `formatTime`, `formatDateTime`, `formatAddress`, the minor-unit
helpers and `HotelError`, and reaches no database code and no `node:` module (a TheHotel test
enforces it), so a guest form can run the same checks as the server. `"sideEffects": false` lets the
bundler drop the rest, except the shipped catalogs: `createI18n` reads all five, so a bundle that
uses it carries every language's messages, whatever the site lists (about 23 KB unminified and
9 KB gzipped for the four beyond English).

## Settings the site must choose

`createHotelDeps({ db, settings })` takes `Partial<HotelSettings>` (`src/core/settings.ts`):

- `clientIpHeader`: the request header that holds exactly the client IP and that your host
  overwrites on every request, so a client cannot set it (check your host's documentation; a
  forwarded-for list whose first entry the client controls is not such a header). It turns on the
  per-client hold cap (`maxActiveHoldsPerClient`, default 3) and fills the payment customer's IP.
  Left `null`, any one client can hold every last room: keep `null` for local development only.
- `clientKeySecret`: the HMAC key that turns the client IP into the stored hold key, so the key
  cannot be reversed to the IP. Required, at least 32 characters, whenever `clientIpHeader` is set
  (`createHotelDeps` throws otherwise). Keep it in a secret environment variable, for example
  `HOTEL_CLIENT_KEY_SECRET`, with a fixed placeholder in `.env.example` for development and tests
  and a random value (e.g. `openssl rand -hex 32`) in production. Changing it only resets the cap
  for holds already open.
- `maxRoomsPerHold`, `maxActiveHoldsPerClient`, `holdMinutes`, `maxPaymentDeclines`: the abuse and
  checkout limits.
- `paymentGraceSeconds` and `paymentAttemptStaleSeconds`: your payment adapters must give up and
  answer `timeout` well within `paymentAttemptStaleSeconds`, which must not exceed
  `paymentGraceSeconds` (`createHotelDeps` throws otherwise). A booking's payment keeps its rooms
  at most `holdMinutes` plus `paymentGraceSeconds` after it was placed (`paymentDeadline`), so a
  provider outage or a refused API key cannot keep them off sale, however often the resolver runs.
  An authorize is sent only while `paymentAttemptStaleSeconds` are left before then, so a payment
  in flight keeps its rooms until it answers; closer to it the booking is cancelled
  (`hold_expired`). Every `action_required`, `declined` and `pending` answer carries `payBefore`,
  the last moment the guest is sure to finish paying (it can come before `holdExpiresAt`): end a
  checkout countdown there.
- `paymentDescription`: the text every authorize of a booking carries (often on the guest's
  statement), from its reference, property name and dates; worked out once and stored. Without it,
  the property's name in the default locale and the dates.
- `i18n` and `paymentMethods`: the site's languages and method ids (above). `i18n` defaults to
  `en` only; `paymentMethods` has no default, and `createHotelDeps` throws without it.
- `guestNames`: whether a Latin-script form of a name in another script is required and whether a
  family name is (above).
- `formatPropertyAddress`: the one-line address emails use where a property has no `addressForms`
  entry for the guest's language (above).
- `bookingHorizonDays` and `maxStayNights`: how far ahead, from each property's own today, and how
  long a stay may be.

Each count is a safe integer of at least 1 (0 for `bookingHorizonDays` and `scarcityThreshold`), so
a value read from an environment variable as text, or a fraction, fails at startup; a setting
passed as `undefined` keeps its default.

## Payment adapters

The site implements `PaymentPort` (`/payments`). Every request carries an idempotency key: the same
key must never move money twice. An authorize may answer `success` with status `authorized`, or
`captured` for a wallet that charges at once; `action_required` with a redirect URL or QR data for
flows the guest finishes at the provider; `declined`; `timeout`; or `error`.

TheHotel resends a key whenever an answer is unknown, so each answer has to say what happened:

- Every request carries `amount` in minor units and its ISO 4217 `currency` (the booking's); use
  `minorUnitDigits(currency)` or `toDecimalString(amount, currency)` from `/pricing` when a
  provider wants another form, and never assume a currency.
- A resend carries the same fields as the first send (amount, currency, method, `paymentToken`,
  reference, description, customer name, email and phone, metadata). Only `customer.ip` may differ
  (the IP of the request that resends it, null from the background resolver), so keep it out of
  whatever the provider compares for idempotency.
- Every request carries the `method` of its attempt (capture, refund and cancel_authorization too),
  so route it to that method's adapter.
- A `success` reports the `amount` and `currency` the provider took, as the request had them. An
  authorize success for another amount or currency is undone (a refund of the amount it reports,
  when that is in the booking's currency) and its booking cancelled (`provider_error`, the
  attempt's `errorCode` `amount_mismatch`), and the admin list flags the booking
  (`paymentAttention`), so a unit bug shows on the first booking instead of marking it paid. A
  capture or refund success for another amount is recorded as reported (a refund never past what
  was paid) and flagged the same way, so a unit bug in a separate refund path shows too. A
  `cancel_authorization` success's `amount` and `currency` are not read (its request carries none).
- `error` with `retryable: false` means the provider certainly did not do the operation and never
  will for that key (for example it refused the request as invalid): TheHotel ends the attempt,
  and for an authorize cancels the booking. When you cannot tell (an outage, your own API key
  refused, an answer you cannot read), answer `timeout` or `retryable: true`.
- `retrieve` answers the provider's record (`success`, `declined`, `action_required`) or null when
  the provider never saw the key. A payment the provider recorded as failed for good is `declined`
  (with `declineCode` `other` when no other fits), so the attempt ends. A lookup that fails answers
  `timeout` or `error`; TheHotel never takes either as the record and sends the same key again
  instead. Once the booking has ended (its hold is gone) it only asks again, on every resolver run,
  and the admin list shows the booking with `paymentAttention` until `retrieve` decides; the
  guest's profile cannot be erased until then.
- Reject only on a programming error. The resolver counts such a rejection in `failed`, passes it
  to `onError` with the attempt the call was for, moves that attempt behind the others and settles
  the rest. In a guest or staff request, whose own write has committed, a rejection counts as a
  retryable error (`adapter_rejected`): the request answers from the booking, `onChange` runs, and
  the resolver takes the attempt up (and reports it if it rejects again).

`retrieve` reports the provider's record for a key, including an open action. It gets the attempt's
`providerReference`, `method`, `amount` and `currency`, and for an authorize the `providerReturn`
the guest came back with, so it can look a payment up by the provider's own id or finish an approval
(a wallet whose approve call needs the token its return carries). For redirect flows the adapter
builds its return URL from `metadata.bookingId`; the site's return page sends the provider's query,
unchanged, as `{ "providerReturn": { ... } }` to `POST /bookings/:id/payment`. TheHotel stores it
on the attempt, so the background resolver can finish the payment if the guest's own request fails.
An empty one is no return. Another return replaces a stored one only when `retrieve` with the stored
one still answers `action_required`, so answer that only when the return you were given cannot
finish the payment, and `timeout` or `error` when you could not ask. An action the guest never
finishes ends when the hold expires: the resolver calls `cancelAuthorization` with its reference
and cancels the booking (`hold_expired`).

Adapters may run on many instances. Keep no outcome only in process memory: derive it from the
request or the provider reference, or read the attempt TheHotel stored.

A guest at a wallet's redirect or QR code cannot switch method or give the room back until the
session ends: the provider may still take the money, so TheHotel starts no second payment and
releases no rooms while it is open. It ends when the guest finishes or cancels at the provider, or
when the hold expires (then the resolver cancels the session).

## Admin pages and the guard

One guard serves route handlers and pages. A guard gets `{ headers }`, so in a Server Component or
Server Action:

```ts
import { headers } from 'next/headers';
import { requireAdmin, listBookingsForAdmin } from '@gahyki/thehotel/admin';
const admin = await requireAdmin(adminGuard, { headers: await headers() });
const page = await listBookingsForAdmin(hotel, admin, { limit: 50 });
```

`requireAdmin` refuses cross-site requests (`Sec-Fetch-Site`) before the guard runs and returns the
`VerifiedAdmin` every admin service needs. The guard should allow only the hosts it serves (compare
`headers.get('host')` with a list), which also defeats DNS rebinding against a local admin.

Guest names, emails and special requests in admin rows, booking views and email payloads are what
the guest typed. Names cannot hold `<` or `>`, but escape every such value in HTML (React does) and
in the `html` part of an email, and neutralize a leading `=`, `+`, `-` or `@` in any spreadsheet
export.

## Running on serverless hosts and Neon

- **Connections.** Each serverless instance has its own pool, so keep it small:
  `createHotelDb({ url, poolMax: 1 })` to `3`, with the runtime `DATABASE_URL` on Neon's pooled
  (connection-pooler) host, or pass your own `pg` Pool as `{ pg }`. TheHotel uses only unnamed
  statements and transaction-scoped advisory locks, which a transaction-mode pooler supports; Prisma
  8's migration runner also takes a transaction-scoped lock, so the CLI may use the same URL.
- **Background work.** Three jobs keep things moving: `deliverPendingMessages` (confirmation and
  cancellation emails), `resolvePendingPayments` (timeouts, wallet returns that never came back,
  refunds, abandoned wallet sessions) and `sweepExpiredHolds` (tidying; availability does not depend
  on it). After a response that changed a booking (the `booking_changed` event of `onChange`, or an
  admin Server Action), run the first two for that booking with Next's `after()`:

  ```ts
  import { after } from 'next/server';
  after(async () => {
    await deliverPendingMessages(delivery, { bookingId });
    await resolvePendingPayments(paymentDeps, { bookingId });
  });
  ```

  and also run all three, without `bookingId`, from a scheduled job as a fallback. How often a
  scheduled job may run depends on your host and plan, which TheHotel does not assume: with a daily
  job alone, an email whose `after()` work was lost waits up to a day. Each call handles at most
  `limit` items (100 holds for the sweep, 50 attempts for the resolver, by default), so a job that
  runs rarely calls again while a call used its whole limit, within the time the job may run:

  ```ts
  let swept = 100;
  while (swept === 100) swept = (await sweepExpiredHolds(hotel)).released;
  await resolvePendingPayments(paymentDeps, {
    onError: (error, attempt) => console.error('payment not settled', attempt, error),
  });
  ```

  `onError` is the place to log an attempt the resolver could not settle (its adapter threw); a
  later run tries it again, after the attempts that waited longer.

## Upgrading to per-property zones, currencies and taxes

Migration `20261230T2220_generic_properties` keeps every row. Rows written before it were all in
Asia/Tokyo, priced in JPY with the tax added on top, so it sets each existing property's
`countryCode` to `JP`, `currency` to `JPY`, `pricesIncludeTax` to false, `taxRounding` to `floor`
and `taxName` to `{ en: 'Tax' }`, and each booking's `currency` to `JPY`; set your own tax name
(and anything else) afterwards. It renames the yen columns to `nightlyRate`, `amount`,
`quotedTotal`, `roomSubtotal`, `feeTotal`, `taxAmount`, `total`, `paidAmount`, `refundedAmount` and
`cancellationFee`, and the address columns to `administrativeArea`, `locality`, `addressLine1`,
`addressLine2`. The address forms keep what each language's emails showed: the romanized address
under `en` and `ko`, the Japanese one-line form (`〒<postal code> <prefecture><municipality><street>
<building>`) under `ja`, `zh-CN` and `zh-TW`. LocalizedText keys `zhCN` and `zhTW` become `zh-CN`
and `zh-TW`. Stored quotes and email payloads move to version 2 (the same amounts under the new
names, the tax line `tax`, `taxIncluded: false`); the empty payloads of erased guests' emails stay
empty. Policy snapshots already carried their zone and stay as they are. Migration
`20261231T0006_open_name_scripts_and_travel_modes` then turns each stored `nameScript` into its ISO
15924 code (`latin` Latn, `han` Hani, `kana` Hrkt, `hangul` Hang; `mixed` and `other` become Zyyy,
undetermined, until the profile's next confirmed booking), and lets `NearbyPlace.mode` take any id
of the site's (`on_foot` and `drive` rows are kept).

The settings had defaults that matched the one site the library served; now the site says them.
To keep today's behaviour, pass:

```ts
settings: {
  i18n: {
    locales: ['en', 'ja', 'zh-CN', 'zh-TW', 'ko'],
    defaultLocale: 'en',
    dateTime: { time: { hour: '2-digit', hourCycle: 'h23' } },
  },
  paymentMethods: ['card', 'alipay', 'wechat_pay', 'kakao_pay'],
  guestNames: { latinForm: 'required', familyName: 'required' },
}
```

Without `paymentMethods`, `createHotelDeps` throws; without `i18n`, guests in any locale but `en`
are refused at `guest.locale`; without `guestNames.latinForm: 'required'`, a name in another script
books without a Latin form; without `dateTime`, times follow each locale's clock ("3:00 PM" in `en`,
"下午3:00" in `zh-TW`) where they were 24-hour in every locale. The shipped wording no longer names
Japan: the policy text ended "All times are Japan Standard Time (JST, Asia/Tokyo)" and named JST
after every time, and "Japan time" was in `STAY_IN_PAST`; a site that keeps that wording passes it
in `messages` (`{zone}` after a deadline, with a `timeZones` label). Code that reads the JSON of the
HTTP API or the service results gets `undefined`, not a type error, for a renamed field, so rename
these:

| Before                                                                                                | Now                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `fromTotalYen` (search hit)                                                                           | `fromTotal`, with the hit's `currency`                                                                             |
| `fromNightlyYen` (calendar)                                                                           | `fromNightly` before or with the tax as entered, `fromNightlyTax`, `taxIncluded`                                   |
| `paidYen`, `refundedYen` (payment)                                                                    | `paidAmount`, `refundedAmount`, with the booking's `currency`                                                      |
| `amountYen` (payment attempt)                                                                         | `amount`, `currency`                                                                                               |
| `cancellation.feeYen`                                                                                 | `cancellation.fee`                                                                                                 |
| quote `roomSubtotalYen`, `feesYen`, `taxableYen`, `taxYen`, `totalYen`, lines' `unitYen`, `amountYen` | `roomSubtotal`, `feeTotal`, `taxableAmount`, `taxAmount`, `total`, `unitAmount`, `amount`                          |
| `PRICE_CHANGED` details `priceChanged.quotedTotalYen`, `totalYen`                                     | `quotedTotal`, `total`, `currency`                                                                                 |
| detail `address.prefecture`, `municipality`, `streetAddress`, `building`, `romanized`                 | `administrativeArea`, `locality`, `addressLine1`, `addressLine2`, `forms` (by locale), `countryCode`, `postalCode` |
| `nameScript` `latin`, `han`, `kana`, `hangul`, `mixed`, `other`                                       | ISO 15924 codes (above)                                                                                            |

`/client` no longer exports `formatYen`, `formatHotelDate`, `formatHotelTime`,
`formatHotelDateTime`, `localize`, `negotiateLocale`, `isLocale`, `errorMessage`, `errorMessages`,
`declineMessage`, `LOCALES` or `DEFAULT_LOCALE`: build an I18n with `createI18n(settings.i18n)`
for the lookups (`localize`, `negotiate`, `isLocale`, `errorMessage`, `declineMessage`, ...), and
use `formatMoney` with the property's currency, `formatDate` and `formatTime`, and `formatDateTime`
with the property's zone.

## What was proven

On the integrated library (every section merged, no stubs), a throwaway Next.js 16.5 app installed
this repository from a local bare SHA-256 clone through a `git+file://` dependency pinned to the
commit (npm ran `prepare`; one copy of Prisma and `pg`). `prisma db push` failed with
`CLI.V7_COMMAND`; `prisma db update --no-advance-ref` applied the contract to an empty Postgres 17
and `prisma db verify` matched. `seedDemoData` with the real clock loaded three properties with
`leapDay` 2028-02-29 and no inventory drift. `next build` (Turbopack, TypeScript 7.1) passed with a
client page importing `/client` and `/dates` and a catch-all route like the one above. Under
`next start` on 127.0.0.1, through that route: `GET /health`, `GET /search` across 29 February
2028, `POST /holds` (201) and `POST /bookings` for a guest from Taiwan with the fake payment port
answered `confirmed`, with no email or phone in the body; the same request again answered
`confirmed` for the same booking, and `/admin` with a guard returning `null` answered 403. The
booking and the new profile both kept the guest's marketing consent.

These runs predate per-property zones, currencies and taxes. Runs on earlier contracts also proved
`prisma db migrate` with `prisma migration status`, that a forged admin principal fails to compile,
and `requireAdmin` in a Server Component refusing a cross-site request and a foreign `Host`.
Installing from GitHub itself (`git+https://github.com/...#<sha>`) was not part of these runs, and
they predate `guestAccess` (`src/http/api.test.ts` and the HTTP tests over the demo seed check it,
with percent-encoded and doubled-slash paths).

## Later: tables of the site's own

If the site needs tables of its own, Prisma 8 accepts a glob of `.prisma` files as the contract, so a
combined contract can include TheHotel's file; that changes who owns the migrations and is a design
decision to make then.
