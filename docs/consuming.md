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

## What was proven

A throwaway Next.js 16.5 app installed this repository from a local bare SHA-256 clone through a
`git+file://` dependency pinned to a commit (npm ran `prepare`; one copy of Prisma and `pg`),
ran `prisma db update` against an empty Postgres 17, seeded a property with the `/testing`
fixtures from a plain `node seed.ts`, mounted `createHealthHandler` in a route handler, built with
`next build` (Turbopack, TypeScript 5.9 and 7.1 both passed), and answered
`GET /api/hotel/health` with `{"data":{"ok":true,"properties":1,...}}` under `next start` and
`next dev`. `prisma db migrate` on a second empty database applied the same migration, and neither
command wrote files when given `--no-advance-ref`. Installing from GitHub itself
(`git+https://github.com/...#<sha>`) was not part of that run.

## Later: tables of the site's own

If the site needs tables of its own, Prisma 8 accepts a glob of `.prisma` files as the contract, so a
combined contract can include TheHotel's file; that changes who owns the migrations and is a design
decision to make then.
