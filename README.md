# TheHotel

A host-neutral TypeScript library for booking and reservations: properties with tier ladders they
name themselves, inventory with holds that cannot oversell, prices in integer minor units of each
property's own currency with a tax the property configures, cancellation policies evaluated in each
property's own time zone, structured addresses, guest profiles in the languages a site chooses, an
email outbox, and HTTP handlers that take a standard `Request` and return a standard `Response`. It
stores data in Postgres through Prisma 8. It has no UI, no deployment and no login; a site supplies
those, plus payment adapters, mail delivery and its own locales, payment methods and content.

## Layout

- `src/<module>/`: one folder per entry point (`dates`, `client`, `pricing`, `cancellation`,
  `i18n`, `inventory`, `booking`, `payments`, `profiles`, `search`, `admin`, `outbox`, `http`,
  `testing`); `index.ts` is the public surface, `types.ts` the contract. `client` is the
  browser-safe entry (guest validation, messages, money, date and address formatting).
- `src/i18n/messages/`: the shipped catalogs (en, ja, zh-Hans, zh-Hant, ko).
- `src/e2e/`: cross-module tests: a guest journey from search to erasure, the HTTP handlers over
  the demo seed, and one named test per core guarantee.
- `src/db/contract.prisma`: the data contract; `contract.json` / `contract.d.ts` are emitted from it.
- `migrations/`: planned migrations applied by consumers.
- `scripts/`: test database, contract check, leak guard.
- `docs/architecture.md`: the design (dates, zones, money, tax and inventory locking in short at
  the top); `docs/consuming.md`: how a site installs, configures and runs it.

## Develop and test

Node 24 and Docker.

```sh
npm install
npm run typecheck && npm run lint && npm test   # unit tests
npm run test:db                                 # throwaway Postgres on 127.0.0.1, then the DB tests
CI=true npm run test:all                        # as CI: empty database, every test, none skipped
npm run leaks:test && npm run leaks             # leak guard self-test, then the guard
npm run contract:check                          # emitted contract and migrations are current
```

DB tests read `TEST_DATABASE_URL`; `npm run test:db` sets it (`TEST_PG_PORT` picks the local port).
Without it they are skipped locally and fail in CI.

## Use it from a site

Install as a git dependency pinned to a commit, list the Prisma 8 packages and `pg` beside it, and
point `prisma.config.ts` at `thehotelOrmConfig()`. Then `npx prisma db update --no-advance-ref`
creates the tables (Prisma 8 has no `db push`). Give each property its time zone, currency, tax and
address; give the deps the site's locales (`settings.i18n`), its payment method ids
(`settings.paymentMethods`, required) and, where its defaults do not fit, which name parts guests
give (`settings.guestNames`). Mount `createBookingApi(...).handle` in a catch-all route, pass a
`PaymentPort`, an `AdminGuard` and a `guestAccess` check that binds holds and bookings to the
browser that made them, and run the email and payment jobs. In production set `clientIpHeader` (it
turns on the per-client hold cap) with a `clientKeySecret`. Browser code imports only `/client` and
`/dates`. A seed uses the `/testing` builders and inserters (or `seedDemoData` with the site's
locales and payment methods). Details in
[docs/consuming.md](docs/consuming.md).

The demo seed's properties, places and reviews are invented sample content. Replace the reviews
with real, verified ones before going live.
