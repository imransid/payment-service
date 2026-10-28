# Phase 3: Client apps, API keys, admin key and audit log

What this phase added:
- Client apps (the tenants).
- Their API keys: shown once, stored as a hash, rotation, revocation, test and live mode.
- An allowlist of return origins.
- The admin key for admin endpoints.
- A "who am I" endpoint for client apps.
- An audit log that records every admin action inside the same transaction.

## The big ideas

- **Two kinds of callers, two guards.** Client apps send `x-api-key`. The `ApiKeyGuard` turns it into "this is app X" and puts that on the request. Admins send `x-admin-key`, which the `AdminKeyGuard` checks. Each guard rejects the other's key, and both give the same 401 for every kind of failure, so an attacker learns nothing.
- **Tenant isolation starts here.** Client-facing handlers read the app id only from `@CurrentClientApp()`, which comes from the authenticated key, never from the request body. Phase 7 adds the "app A cannot read app B's payment" test.
- **One transaction per admin action.** `UnitOfWork.run()` opens a database transaction. Repositories join it on their own, thanks to `AsyncLocalStorage`. So "change the app" and "write its audit entry" commit together or not at all. Payments use the same mechanism later for the outbox.

## Files

### `src/shared/application/unit-of-work.ts` and `src/shared/infrastructure/prisma/prisma-transactions.ts`
- **What:** `UnitOfWork` is the port (an abstract class, so Nest can inject it). `PrismaTransactions` implements it with `prisma.$transaction` and keeps the open transaction in `AsyncLocalStorage`. Repositories always use `transactions.db`.
- **Why this way:** use cases stay free of Prisma types, repositories don't need a transaction parameter, and nested `run()` calls join the outer transaction.
- **Without it:** an admin change could be saved while its audit entry was lost, or a payment change without its outbox event.
- **Reusable:** yes, this is a common pattern.

### `src/shared/infrastructure/core.module.ts`
- **What:** a global module with `PrismaService`, `PrismaTransactions`, `UnitOfWork` and the system `Clock`. It replaces Phase 2's `PrismaModule`.
- **Reusable:** yes.

### `src/shared/infrastructure/crypto/hashing.ts`
- **What:** SHA-256, HMAC-SHA256, constant-time compare, and random tokens.
- **Why this way:** `constantTimeEquals` hashes both sides first, so `timingSafeEqual` always gets equal lengths and never throws. Comparing secrets with `===` leaks how many characters matched through timing.
- **Reusable:** yes.

### `src/shared/interface/auth/admin-key.guard.ts` and `admin-auth.decorator.ts`
- **What:** the guard compares `x-admin-key` with `ADMIN_KEY` (env, at least 32 characters) in constant time. It reads the optional `x-admin-actor` header (for example `rafa`) and records it as `admin:rafa`. `@AdminAuth()` bundles the guard, the Swagger `admin-key` lock and the actor header. `@CurrentAdmin()` gives use cases `{ actor, correlationId }` for the audit log.
- **Why this way:** one decorator means the guard and the docs can never drift apart.
- **Reusable:** yes.

### `src/modules/client-apps/domain/api-key-rules.ts`
- **What:** a key's status (`active`, `expiring`, `expired`, `revoked`), the limit of 2 usable keys per mode, and when a key may be rotated.
- **Why this way:** pure rules with no database, so they are unit tested case by case.
- **Without it:** the limit and the rotation rules would be scattered across use cases.
- **Specific:** to this service.

### `src/modules/client-apps/domain/return-origin.ts`
- **What:** `normalizeReturnOrigin` accepts only a bare origin (`https://shop.example.com`), with https, or http for localhost. `isReturnUrlAllowed` checks a full `returnUrl` against the list.
- **Why this way:** origins are compared exactly. So `https://shop.example.com.evil.com` or `//shop.example.com` can never pass, and that's what stops open redirects (spec 8.10).
- **Reusable:** yes.

### `src/modules/client-apps/application/api-key-codec.ts`
- **What:** the key format `psk_<test|live>_<12 char id>_<43 char secret>`. The part before the secret is the public "prefix": stored in clear, unique, and used to find the key. Only a SHA-256 hash of the full key is stored.
- **Why this way:** lookup by prefix is one indexed query, then the hash is compared in constant time. The mode is visible in the key itself, so nobody mixes up test and live keys. API keys are long random values, so a fast hash (SHA-256) is enough; slow password hashes are for short, human-chosen passwords.
- **Reusable:** yes.

### `src/modules/client-apps/application/use-cases/*.ts`
- **What:** one class per action:
  - create, list, get, update and delete an app;
  - issue, rotate and revoke a key;
  - add and remove a return origin;
  - authenticate a key.
- **Why this way:**
  - Each admin use case runs in `UnitOfWork.run()` and writes an audit entry.
  - **Create** issues the first key in the same transaction.
  - **Rotate** gives the new key and keeps the old one working for `graceHours` (default 24): two keys side by side, as spec 8.1 asks.
  - **Delete** is refused once the app has payments, because payments are financial records. Disable the app instead.
  - **Authenticate** updates `lastUsedAt` at most once a minute, so busy apps don't cause a database write on every request.
- **Specific:** to this service; the pattern is reusable.

### `src/modules/client-apps/infrastructure/prisma-client-app.repository.ts`
- **What:** the Prisma implementation of the `ClientAppRepository` port. It maps database rows to plain records, including `TEST` and `LIVE` to `test` and `live`.
- **Why this way:** a unique-constraint error on return origins becomes the domain error `RETURN_ORIGIN_ALREADY_ADDED` (409).
- **Reusable:** the pattern is.

### `src/modules/client-apps/interface/*`
- **What:**
  - **Admin controller:** 10 endpoints under `/v1/admin/client-apps`.
  - **Client controller:** `GET /v1/client-app` ("who am I").
  - **Guard:** `ApiKeyGuard` with `@ClientAppAuth()` and `@CurrentClientApp()`.
  - **DTOs and mappers.**
- **Why this way:**
  - Mappers copy response fields one by one, so a hash can never leak into a response by accident.
  - `@CurrentClientApp()` throws if a route forgot the guard, instead of serving data without a tenant.
  - Every endpoint has an `operationId`, examples and documented errors.
- **Specific:** to this service.

### `src/modules/audit/*`
- **What:** the `AuditTrail` port and its Prisma implementation. It masks secret-looking fields (`key`, `keyHash`, `secret`, `credentials`, and others) before saving, so use cases can pass whole records. Also `GET /v1/admin/audit-logs`.
- **Why this way:** the module is global, because every admin action anywhere writes to the same trail.
- **Reusable:** yes.

### `src/shared/interface/errors/domain-error-status.ts`
- **What:** the new conflict codes (too many keys, already rotating, already revoked, has payments, duplicate origin) map to 409. Any `*_NOT_FOUND` maps to 404. Every other broken rule maps to 422.

### `postman/build-collection.mjs`
- **What:** the "00 Setup" folder now walks through every client app action and saves `clientAppId`, `apiKey` and `apiKeyId`. "05 Security checks" covers keys missing, wrong or used on the wrong side. The builder also writes both environment files.

## Tests

- **Unit:**
  - key status and limits for every case;
  - return origin normalization and the allowlist, including tricky evil-host cases;
  - the key format;
  - masking;
  - hashing helpers (against known SHA-256 and HMAC test vectors).
- **E2E (`test/client-apps.e2e-spec.ts`):** admin auth, key shown once, who am I, wrong keys, disable and enable, the 2-key limit, rotation with and without grace, revocation, cross-app key ids (404), return origins, delete, and the audit log with actor and correlation id but no full key.
- **The docs guard got stricter:** Admin-tagged endpoints must use `admin-key`, other locked endpoints `api-key`, and public endpoints none.
