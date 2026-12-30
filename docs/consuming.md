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

## Seeding

A seed is plain Node code against `@gahyki/thehotel/testing`, run once on an empty database.
Either call `seedDemoData(db, { clock, bookingHorizonDays })` for TheHotel's generic demo, or (as a
branded site does) build your own data with the same builders and inserters, never writing
TheHotel's tables through `db.orm` directly:

```ts
import { createHotelDb, systemClock } from '@gahyki/thehotel';
import { addDays, todayInHotelZone } from '@gahyki/thehotel/dates';
import {
  buildPropertyFixture,
  findInventoryDrift,
  insertAmenities,
  insertInventory,
  insertPropertyContent,
  insertPropertyFixture,
} from '@gahyki/thehotel/testing';

const db = createHotelDb({ url: process.env.DATABASE_URL });
const today = todayInHotelZone(systemClock.now());
const fixture = buildPropertyFixture({
  n: 1,
  slug: 'my-stay',
  region: { code: 'okinawa', name: okinawaName },
  area: { code: 'chatan', name: chatanName },
  property: { name, tagline, description, checkInTime: '15:00', checkOutTime: '11:00' },
  lowerTiers: [{ code: 'family-suite', kind: 'suite', name: familySuiteName }],
  roomTypes: { double_king: { sofaBeds: 1, maxGuests: 5 } },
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

`insertInventory` takes many ranges and writes 1,000 nights per statement, so a year and a half of
ten room types is a handful of round trips. Fixture ids come from `fixtureId(kind, n)`; pass ids
made the same way for photos, reviews and nearby places, and the same seed gives the same rows.
`expireHoldNow(db, holdId, now)` ends a hold at once for an end-to-end hold-expiry test. For
leap-year scenarios use `nextLeapDay(today)`: stays across it are bookable
only while it is inside `bookingHorizonDays` (default 540, about 18 months). From 2026-12-29 that is
2028-02-29; after that day the next one, 2032-02-29, comes inside the horizon only in September
2030, and `seedDemoData` reports `leapDay: null` until then. A site that lowers the horizon loses
those stays until closer to the date. The returned `DemoSeed` also lists its `bookings`, the
`fullyBooked` stays (one property is sold out entirely) and a bookable `leapStay`, for end-to-end tests.

## Mounting the handlers in Next.js

```ts
// lib/hotel.ts — module scope, one client per process
import { createHotelDb, createHotelDeps } from '@gahyki/thehotel';
export const hotel = createHotelDeps({ db: createHotelDb({ url: process.env.DATABASE_URL }) });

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
first query fails instead. Single handlers such as `createHealthHandler(hotel)` can be mounted on
their own routes the same way.

`onChange` is awaited after every successful write (`hold_created`, `hold_released`,
`booking_changed` with the booking and hold ids) and before the response goes out, so it can
schedule work with `after()` or set a cookie (for example to bind a confirmation page to the
browser that booked). It is not called for reads or refused requests, and a throw from it is
ignored, because the write has already committed: handle your own errors there.

`POST /bookings` (same `holdId`) and `POST /bookings/:id/payment` are idempotent: once the payment is
settled they answer `confirmed` or `failed` from the booking, so "Check again" after a lost
response, or a return from a wallet after another tab finished, shows the real result.

## Browser code

Client components import TheHotel at runtime only from `@gahyki/thehotel/client` and
`@gahyki/thehotel/dates`; everything else is `import type`. `/client` has `validateGuestInput`,
`detectNameScript`, `normalizeEmail`, `normalizePhone`, `errorMessage(s)`, `declineMessage`, the
locale helpers, `formatYen` and the JST formatters, `tierKindLabel` and `HotelError`, and reaches
no database code and no `node:` module (a TheHotel test enforces it), so a guest form can run the
same checks as the server. `"sideEffects": false` lets the bundler drop the rest.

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
  `paymentGraceSeconds`.

## Payment adapters

The site implements `PaymentPort` (`/payments`). Every request carries an idempotency key: the same
key must never move money twice. An authorize may answer `success` with status `authorized`, or
`captured` for a wallet that charges at once; `action_required` with a redirect URL or QR data for
flows the guest finishes at the provider; `declined`; `timeout`; or `error`.

`retrieve` reports the provider's record for a key, including an open action. It gets the
attempt's `providerReference`, `method` and `amountYen`, and for an authorize the `providerReturn`
the guest came back with, so it can look a payment up by the provider's own id or finish an
approval (Kakao Pay's approve needs `tid` and `pg_token`). For redirect flows the adapter builds its
return URL from `metadata.bookingId`; the site's return page sends the provider's query, unchanged,
as `{ "providerReturn": { ... } }` to `POST /bookings/:id/payment`. TheHotel stores it on the
attempt, so the background resolver can finish the payment if the guest's own request fails. An
action the guest never finishes ends when the hold expires: the resolver calls
`cancelAuthorization` with its reference and cancels the booking (`hold_expired`).

Adapters may run on many instances. Keep no outcome only in process memory: derive it from the
request or the provider reference, or read the attempt TheHotel stored.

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
  job alone, an email whose `after()` work was lost waits up to a day.

## What was proven

On the contract amended for the site (`/client`, regions and areas, nearby places, the HMAC client
key, idempotent retries, `onChange`), a throwaway Node 24 consumer installed this repository from a
local bare SHA-256 clone through a `git+file://` dependency pinned to the commit (npm ran `prepare`;
one copy of Prisma and `pg`). `tsc` (TypeScript 7.1) type-checked a module using `/client`, `/http`
with `onChange`, the new `RetrieveRequest`, `HoldView`, `PropertyList`, the calendar and `/testing`.
`prisma db update --no-advance-ref` applied the contract to an empty Postgres 17 and
`prisma db verify` matched. `insertPropertyFixture` (creating its region and area),
`insertPropertyContent` and one batched `insertInventory` (1,080 nights) loaded a property,
`findInventoryDrift` found nothing, and `createHealthHandler` answered
`{"data":{"ok":true,"properties":1,...}}`. `createHotelDeps` refused `clientIpHeader` without
`clientKeySecret`. The installed `dist/client` reached only TheHotel's pure modules, and its
`package.json` carried `"sideEffects": false`.

Earlier, on the previous contract, a throwaway Next.js 16.5 app installed this repository from a
local bare SHA-256 clone through a `git+file://` dependency pinned to a commit (npm ran `prepare`;
one copy of Prisma and `pg`).
`prisma db push` failed with `CLI.V7_COMMAND`; `prisma db update` applied the contract to an empty
Postgres 17 and `prisma db verify` matched; `prisma db migrate` on a second empty database applied
the migration and `prisma migration status` reported it applied; with `--no-advance-ref` neither
wrote files. A plain `node seed.ts` loaded a property with the `/testing` fixtures and a booking
with `insertBookingFixture` across 29 February 2028 (accepted by `assertBookableStay` with the real
clock and default settings), and `findInventoryDrift` found nothing. `next build` (Turbopack) passed
with TypeScript 7.1 and 5.9, and a forged admin principal failed to compile. Under `next start`,
`GET /api/hotel/health` answered `{"data":{"ok":true,"properties":1,...}}`, and a Server Component
calling `requireAdmin(guard, { headers: await headers() })` allowed the guarded host and refused a
cross-site request and a foreign `Host`. `next dev` served the health route in an earlier run of the
same setup. Installing from GitHub itself (`git+https://github.com/...#<sha>`) was not part of
these runs.

## Later: tables of the site's own

If the site needs tables of its own, Prisma 8 accepts a glob of `.prisma` files as the contract, so a
combined contract can include TheHotel's file; that changes who owns the migrations and is a design
decision to make then.
