# TheHotel

A host-neutral TypeScript library for booking hotel rooms in Japan: properties and room tiers
(Double King always on top), inventory with holds that cannot oversell, prices in integer yen with
consumption tax, cancellation policies evaluated in Asia/Tokyo, guest profiles, an email outbox, and
HTTP handlers that take a standard `Request` and return a standard `Response`. It stores data in
Postgres through Prisma 8. It has no UI, no deployment and no login; a site such as ArahaStay
supplies those, plus payment adapters and mail delivery.

## Layout

- `src/<module>/` — one folder per entry point (`dates`, `client`, `pricing`, `cancellation`,
  `i18n`, `inventory`, `booking`, `payments`, `profiles`, `search`, `admin`, `outbox`, `http`,
  `testing`); `index.ts` is the public surface, `types.ts` the contract. `client` is the
  browser-safe entry (guest validation, messages, formatting).
- `src/db/contract.prisma` — the data contract; `contract.json` / `contract.d.ts` are emitted from it.
- `migrations/` — planned migrations applied by consumers.
- `scripts/` — test database, contract check, leak guard.
- `docs/architecture.md` — the design; `docs/consuming.md` — how a site installs and runs it.

## Develop and test

Node 24 and Docker.

```sh
npm install
npm run typecheck && npm run lint && npm test   # unit tests
npm run test:db                                 # throwaway Postgres on 127.0.0.1, then the DB tests
npm run leaks:test && npm run leaks             # leak guard self-test, then the guard
npm run contract:check                          # emitted contract and migrations are current
```

DB tests read `TEST_DATABASE_URL`; `npm run test:db` sets it. Without it they are skipped locally
and fail in CI.

## Use it from a site

Install as a git dependency pinned to a commit, list the Prisma 8 packages and `pg` beside it, and
point `prisma.config.ts` at `thehotelOrmConfig()`. Then
`npx prisma db update --no-advance-ref` creates the tables (Prisma 8 has no `db push`). In
production set `clientIpHeader` (it turns on the per-client hold cap) with a `clientKeySecret`, and
run the email and payment jobs. Browser code imports only `/client` and `/dates`. A seed uses the
`/testing` builders and inserters (or `seedDemoData`). Details in
[docs/consuming.md](docs/consuming.md).

The demo seed's reviews are sample content. Replace them with real, verified reviews before going live.
