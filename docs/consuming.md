# Consuming TheHotel

How a site (for example a Next.js app on Vercel with Neon) installs and runs TheHotel.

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

where `npm run seed` runs a script that calls `seedDemoData(db, { clock })` from
`@gahyki/thehotel/testing`. The demo reviews are sample content: replace them with real, verified
reviews before going live.

The demo includes stays across 29 February 2028. They are bookable only while that date is inside
`bookingHorizonDays` (default 540 days, about 18 months): from 6 September 2026 until the stay
begins. A site that lowers the horizon loses those stays from the demo until closer to the date.

## Mounting the handlers in Next.js

```ts
// lib/hotel.ts — module scope, one client per process
import { createHotelDb, createHotelDeps } from '@gahyki/thehotel';
export const hotel = createHotelDeps({ db: createHotelDb({ url: process.env.DATABASE_URL }) });

// app/api/hotel/[...path]/route.ts
import { createBookingApi } from '@gahyki/thehotel/http';
import { hotel } from '@/lib/hotel';
import { adminGuard } from '@/admin/guard';
import { paymentsFor } from '@/payments';
const api = createBookingApi({
  deps: hotel,
  payments: paymentsFor,
  basePath: '/api/hotel',
  adminGuard,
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

## Settings the site must choose

`createHotelDeps({ db, settings })` takes `Partial<HotelSettings>` (`src/core/settings.ts`):

- `clientIpHeader`: the request header that holds exactly the client IP and that your host
  overwrites on every request, so a client cannot set it (check your host's documentation; a
  forwarded-for list whose first entry the client controls is not such a header). It turns on the
  per-client hold cap (`maxActiveHoldsPerClient`) and fills the payment customer's IP. Left `null`,
  any one client can hold every last room: keep `null` for local development only.
- `maxRoomsPerHold`, `maxActiveHoldsPerClient`, `holdMinutes`, `maxPaymentDeclines`: the abuse and
  checkout limits.
- `paymentGraceSeconds` and `paymentAttemptStaleSeconds`: your payment adapters must give up and
  answer `timeout` well within `paymentAttemptStaleSeconds`, which must not exceed
  `paymentGraceSeconds`.

## Payment adapters

The site implements `PaymentPort` (`/payments`). Every request carries an idempotency key: the same
key must never move money twice. An authorize may answer `success` with status `authorized`, or
`captured` for a wallet that charges at once; `action_required` with a redirect URL or QR data for
flows the guest finishes at the provider (the adapter builds its return URL from
`metadata.bookingId`, and the return calls `POST /bookings/:id/payment`); `declined`; `timeout`; or
`error`. `retrieve` reports the provider's record for a key, including an open action.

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

## Running on Vercel and Neon

- **Connections.** Each serverless instance has its own pool, so keep it small:
  `createHotelDb({ url, poolMax: 1 })` to `3`, with the runtime `DATABASE_URL` on Neon's pooled
  (connection-pooler) host, or pass your own `pg` Pool as `{ pg }`. TheHotel uses only unnamed
  statements and transaction-scoped advisory locks, which a transaction-mode pooler supports; Prisma
  8's migration runner also takes a transaction-scoped lock, so the CLI may use the same URL.
- **Background work.** Three jobs keep things moving: `deliverPendingMessages` (confirmation and
  cancellation emails), `resolvePendingPayments` (timeouts, wallet returns that never came back,
  refunds) and `sweepExpiredHolds` (tidying; availability does not depend on it). After a response
  that changed a booking (`POST /bookings`, the payment retry, an admin cancel), run the first two for
  that booking with Next's `after()`:

  ```ts
  import { after } from 'next/server';
  after(async () => {
    await deliverPendingMessages(delivery, { bookingId });
    await resolvePendingPayments(paymentDeps, { bookingId });
  });
  ```

  and also run all three, without `bookingId`, from a scheduled job as a fallback. How often a
  scheduled job may run depends on your plan; check it, since a daily job alone would delay a missed
  email by up to a day.

## What was proven

A throwaway Next.js 16.5 app installed this repository from a local bare SHA-256 clone through a
`git+file://` dependency pinned to a commit (npm ran `prepare`; one copy of Prisma and `pg`).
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
