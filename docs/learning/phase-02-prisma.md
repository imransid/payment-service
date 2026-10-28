# Phase 2: Prisma schema and shared kernel

What this phase added: the database schema for every model in the spec, the first migration, a separate test database that is rebuilt on every e2e run, a database readiness check, and the shared domain building blocks (`Money`, `Currency`, `DomainError`, `Clock`).

## What is different in Prisma 7 (compared to Prisma 4, 5 and 6)

1. **The client is generated into your code, not into `node_modules`.** The new generator is called `prisma-client` (the old one was `prisma-client-js`). You choose the output folder. Ours is `src/generated/prisma`, and we import `PrismaClient` from there. The folder is git-ignored and rebuilt by `prisma generate`, which runs on `npm install` (postinstall) and on `npm run build`.
2. **It writes real ES modules.** With `moduleFormat = "esm"` and `importFileExtension = "js"` the generated files use `import ... from "./enums.js"`, which is exactly what our Nest 12 ES module setup needs.
3. **No Rust query engine by default.** Older Prisma shipped a native binary that ran every query. Prisma 7 does that work in TypeScript and talks to the database through a **driver adapter**. For Postgres that is `@prisma/adapter-pg`, which uses the normal `pg` driver. That means you must pass an adapter when you create the client: `new PrismaClient({ adapter: new PrismaPg({ connectionString }) })`.
4. **Configuration moved to `prisma.config.ts`.** The schema path, the migrations folder and the database URL live there now. The `url = env("DATABASE_URL")` line is gone from `schema.prisma`, and the old `"prisma"` block in `package.json` is not used.
5. **The CLI no longer reads `.env` by itself.** Our `prisma.config.ts` loads it with Node 24's built-in `process.loadEnvFile()`. Variables that are already set win, which is how the test setup points Prisma at the test database.
6. **Newer Node and TypeScript.** Prisma 7.10.1 needs Node 20.19+, 22.12+ or 24+.
7. **`prisma init` changed.** It now also drops AI agent "skill" files into an `.agents/` folder, and in 7.10.1 it names the config `prisma7.config.ts` (both `prisma.config.ts` and `prisma7.config.ts` are loaded). We wrote the files by hand instead, using the standard name `prisma.config.ts`.
8. **Safety guard for AI agents.** `prisma migrate reset` refuses to run when it detects an AI agent (Claude Code, Cursor and others) unless `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` holds the user's exact consent text. People running it by hand are not affected.

## Files

### `prisma/schema.prisma`
- **What:** all 13 tables from spec section 10, plus enums for every status.
- **Why this way:**
  - UUID ids.
  - Money as `BigInt` minor units plus a 3 letter currency.
  - `createdAt` and `updatedAt` everywhere, and indexes on every lookup column.
  - Payments, attempts, refunds and outbox events take their id from the application, not the database. The domain then knows the id before saving, which the outbox and the gateway order reference both need.
  - Provider names are plain strings, not an enum, so a new gateway needs no migration.
  - Attempts also store `providerOrderId`, because the Kashier docs show refunds are made against Kashier's own order id.
  - Webhook events get `dedupeKey` only after the signature is checked. Otherwise a forged event could take the slot of the real one.
- **Without it:** no database.
- **Reusable:** the conventions are. The models are specific.

### `prisma/migrations/20261028140000_init/migration.sql`
- **What:** the SQL that creates everything.
- **Why this way:** generated with `prisma migrate diff --from-empty --to-schema`, because `migrate dev` needs an interactive terminal. Once a migration is applied it must never be edited: later changes always get a new migration.
- **Without it:** `migrate deploy` would have nothing to apply.
- **Reusable:** the pattern is.

### `prisma.config.ts`
- **What:** tells the Prisma CLI where the schema, migrations and database are.
- **Why this way:** it's the Prisma 7 way, as explained above.
- **Without it:** the CLI cannot find the database URL.
- **Reusable:** yes.

### `src/shared/infrastructure/prisma/prisma.service.ts` and `prisma.module.ts`
- **What:** the single database client, available everywhere (global module).
- **Why this way:**
  - It extends `PrismaClient`, so repositories inject one class.
  - It connects in `onModuleInit`, so a wrong `DATABASE_URL` fails at startup.
  - It disconnects on shutdown.
- **Without it:** each module would create its own connection pool.
- **Reusable:** yes.

### `src/shared/domain/money.ts`
- **What:** an amount in integer minor units plus a `Currency`.
- **Why this way:**
  - Floats cannot represent money exactly.
  - It's immutable, and subtracting below zero throws.
  - `fromMajorString` and `toMajorString` convert to and from what gateways use (`"100.00"`), rejecting extra decimals instead of rounding silently.
- **Without it:** rounding bugs, and mixed-currency sums.
- **Reusable:** yes.

### `src/shared/domain/currency.ts`
- **What:** a validated ISO 4217 code and its number of decimals.
- **Why this way:** the decimals come from an explicit ISO 4217 table, not from `Intl`. `Intl` follows display rules that differ from ISO for a few currencies, and a wrong exponent would multiply amounts by 10 or 100.
- **Without it:** `"EGX"` would be accepted, and JPY or KWD amounts would be wrong.
- **Reusable:** yes.

### `src/shared/domain/domain-error.ts`
- **What:** the one error type the domain throws, with a stable `code`.
- **Why this way:** the domain must not know about HTTP. `src/shared/interface/errors/domain-error-status.ts` turns codes into status codes in one place:
  - 404 for `*_NOT_FOUND`;
  - 409 for state conflicts;
  - 422 for everything else.
- **Without it:** business errors would surface as 500s.
- **Reusable:** yes.

### `src/shared/domain/clock.ts`
- **What:** a `Clock` interface and its injection token.
- **Why this way:** expiry, retries and retention depend on time. Code asks the clock, so tests can use a fake clock (Phase 11).
- **Without it:** time-based tests would need real waiting.
- **Reusable:** yes.

### `src/modules/health/interface/health.controller.ts`
- **What:** `GET /health/ready` was added.
- **Why this way:** `/health` (liveness) stays independent of the database, so Docker does not restart the app just because Postgres blinked. `/health/ready` says whether the app can serve real traffic, and returns 503 if the database is down.
- **Without it:** no way for a load balancer to know the database is down.
- **Reusable:** yes.

### `test/setup/test-database.ts` and `test/setup/prepare-test-database.ts`
- **What:** the e2e tests use `TEST_DATABASE_URL` (default `payment_service_test`). Before every run, the test database is created if missing, and pending migrations are applied with `prisma migrate deploy`.
- **Why this way:**
  - It never deletes anything. Tests don't need a clean database, because each test creates its own client app and orders with unique ids.
  - A guard refuses any database whose name does not end in `_test`.
- **Without it:** tests would share data with development.
- **Reusable:** yes.
- **Change made in Phase 5:** this used to run `prisma migrate reset`. That needed Prisma's AI-agent consent, which an agent must not assert on its own. See `docs/learning/phase-05-payment-domain.md`.

### `scripts/quality-gate.sh` (`npm run gate`)
- **What:** runs all the gate checks in order:
  - type-check, lint and unit tests;
  - e2e tests;
  - build and docs export;
  - start the app and run Newman;
  - the dash check.
- **Why this way:** every phase runs exactly the same checks, and you can rerun them with one command.
- **Without it:** checks get skipped by accident.
- **Reusable:** yes.

### `postman/build-collection.mjs` (`npm run postman:build`)
- **What:** builds the Postman collection JSON from readable JavaScript definitions.
- **Why this way:** the collection stays hand-curated (order, saved ids, scripts), but nobody has to edit thousands of lines of JSON by hand. Each request carries its `operationId`.
- **Without it:** large JSON edits, which break easily.
- **Reusable:** yes.

### `Dockerfile` and `docker-compose.yml`
- **What:**
  - The build stage now generates the Prisma client.
  - A new `prod-deps` stage keeps the runtime image free of the Prisma CLI.
  - A one-shot `migrate` service runs `prisma migrate deploy` before the app starts (with `--profile app`).
- **Without it:** the app container would start against an empty database.
- **Reusable:** yes.

## Changes that are not new files

- **Host port 5434 instead of 5433:** port 5433 on this machine belongs to another project's container (`bpos-postgres`), which Docker starts automatically. Changing our port touches nothing outside this project.
- **`.oxlintrc.json`, `.prettierignore` and `.gitignore`:** generated code is never linted, formatted or committed.
- **`DATABASE_URL` is now required** (env validation), and the env unit tests build on one `BASE` env object, so future required variables only need adding there.

## Tests

- 53 new unit tests for `Money` and `Currency`, covering:
  - parsing and formatting;
  - decimals per currency;
  - mixing currencies;
  - negative results;
  - immutability;
  - exact round-trips.
- The e2e suite now runs against the rebuilt test database, and checks `/health/ready`.
- **Test fix:** the docs guard caught `getReadiness` as an endpoint without a security scheme. That was correct behaviour: readiness is public on purpose, like `/health`, so it was added to the explicit public list in `test/docs.e2e-spec.ts`.
