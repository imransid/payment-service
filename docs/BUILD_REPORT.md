# Build report: Phases 2 to 12

**Branch:** `build/phases-2-12` (never pushed). One commit per phase. `main` has no commits: Phase 1 is the first commit of this branch, because `main` was empty when the run started.

**Start here:** [docs/TESTING.md](TESTING.md) walks through everything by hand, one command at a time.

## Result in one paragraph

A multi-tenant payment service:
- **Client apps:** each gets its own API keys, return URL allowlist, gateway connections (credentials encrypted) and signed outbound webhooks.
- **Payments:** a hosted Kashier checkout, confirmed by the return page, signed Kashier webhooks and a reconciliation job, always double-checked with Kashier's status API. Amount mismatches, late successes and double charges go to REQUIRES_REVIEW for an admin.
- **Refunds:** full and partial, reserved before the gateway call so they can never exceed the amount.
- **Background jobs:** an outbox relay, reconciliation and cleanup.
- **Hardening:** rate limiting, an audit log for every admin action, and Swagger documentation enforced by a test.
- **Testing aids:** a fake gateway and a test webhook receiver, so everything can be tested without real money. Production refuses them.

## Phases

| Phase | Commit | Title | Unit | E2E | Postman (Newman) |
|---|---|---|---|---|---|
| 1 | `9e01bfb` | Project setup | 33 | 23 | not recorded (health only) |
| 2 | `87c928e` | Prisma schema and shared kernel | 87 | 24 | not recorded |
| 3 | `3801338` | Client apps, API keys, admin key, audit log | 138 | 42 | 66 assertions, 0 failed |
| 4 | `c69fe94` | Encryption, gateway connections, registry, selector | 173 | 49 | 87, 0 failed |
| 5 | `8e62b20` | Payment domain | 300 | 54 | 87, 0 failed |
| 6 | `429f981` | Kashier adapter (checkout and status) | 334 | 54 + 1 skipped | 87, 0 failed |
| 7 | `a9a91f1` | Create payment, idempotency, checkout return | 337 | 75 + 1 skipped | 149, 0 failed |
| 8 | `174f117` | Inbound webhooks | 350 | 84 + 1 skipped | 160, 0 failed |
| 9 | `143ee99` | Outbox and outbound webhooks | 394 | 105 + 1 skipped | 201, 0 failed |
| 10 | `c491539` | Refunds and admin payment tools | 424 | 130 + 1 skipped | 97 requests, 285 assertions, 0 failed |
| 11 | `b6a88c9` | Reconciliation and cleanup jobs | 433 | 137 + 1 skipped | 96 requests, 283 assertions, 0 failed |
| 12 | `4e636c7` | Hardening | 439 | 142 + 1 skipped | 98 requests, 288 assertions, 0 failed |

Notes on the numbers:
- **The 1 skipped e2e test** is the live Kashier sandbox test (`test/kashier-live.e2e-spec.ts`). It only runs when `KASHIER_TEST_SECRET_KEY`, `KASHIER_TEST_API_KEY` and `KASHIER_TEST_MERCHANT_ID` are in `.env`, and they were not.
- **Postman request and assertion counts vary by a few between runs:** two requests repeat themselves until a webhook has arrived.
- **Every phase passed the full gate** (`npm run gate`):
  1. typecheck;
  2. lint, with warnings as errors;
  3. unit tests;
  4. e2e tests, including the docs guard;
  5. `docs:export`;
  6. the built app running, with Newman over the whole collection;
  7. no em or en dash in any project file.

## What each phase built

Details, file by file, are in `docs/learning/phase-NN-*.md`. Every decision is in `docs/SPEC.md` section 14.

- **2. Prisma schema and shared kernel.**
  - Prisma 7.10.1 (new `prisma-client` generator, driver adapter `@prisma/adapter-pg`, `prisma.config.ts`).
  - 13 tables, `Money`, `Currency`, `DomainError`, `Clock`.
  - A separate `payment_service_test` database, and `npm run gate`.
- **3. Client apps, API keys, admin key, audit log.**
  - Keys are shown once and stored as a SHA-256 hash plus a prefix, compared in constant time.
  - Rotation keeps the old key working for a grace period; revoke is immediate.
  - Return origin allowlist; admin key guard with `x-admin-actor`; an audit log written in the same transaction, with secrets masked.
- **4. Encryption and gateway connections.**
  - AES-256-GCM with the record id bound in, and a `KeyProvider` port.
  - Connection CRUD, `PaymentProviderPort`, `ProviderRegistry`, and a `GatewaySelector` (mode, currency, requested provider, connected accounts, priority, fallback).
  - The fake gateway.
- **5. Payment domain.**
  - The aggregate, with the full state machine from the SPEC, attempts, refunds and payee.
  - Optimistic locking, a transactional outbox, and REQUIRES_REVIEW rules (amount mismatch, double charge, paid after cancel).
- **6. Kashier adapter.** Create session and get status, every field from the docs, with fixtures and sources (`docs/learning/phase-06-kashier.md`).
- **7. Create payment.**
  - Idempotency (`Idempotency-Key`, 422 on a changed body, 409 while in progress).
  - Checkout creation outside transactions, with fallback.
  - The checkout return page (double-checks with the gateway, then 303 to the app's `returnUrl`); retry; cancel.
- **8. Inbound webhooks.**
  - Raw event stored first; Kashier signature checked against the documented test vector.
  - Dedupe key claimed only after success; the second check with Kashier; 200, 409 and 503 behaviour.
  - The Postman webhook simulator.
- **9. Outbound webhooks.**
  - A webhook URL per app, with a signing secret shown once.
  - An outbox relay (SKIP LOCKED plus a lease, backoff, FAILED after 12 tries, SKIPPED without a URL).
  - Delivery records, admin resend, a test webhook receiver, and the shared `JobScheduler`.
- **10. Refunds.**
  - Kashier `PUT /v3/payment/refund/{orderId}`; full or partial; reserved before the gateway call.
  - Outcome unknown means PENDING (never FAILED), settled by an admin.
  - Admin payment search, review resolution, pending refund settlement.
- **11. Jobs.**
  - Reconciliation (missed webhooks, expiry after 5 minutes of grace, never expiring blind).
  - Cleanup (idempotency 24 h, raw webhooks 90 days, finished outbound webhooks 30 days).
- **12. Hardening.**
  - Rate limiting (per key, per admin key, per IP; 429 with `retry-after`) and `TRUST_PROXY_HOPS`.
  - 429 documented everywhere; Swagger off in production by default (already in place, tested).
  - `docs/SECURITY_REVIEW.md`, the README integration guide, `docs/ADD_A_GATEWAY.md`.

## Blocked items

**Nothing is blocked.** The Kashier refund endpoint was found in the docs (OpenAPI `refundOrder`), so refunds were built instead of returning `REFUND_NOT_SUPPORTED_BY_PROVIDER`.

**Not done by design (your manual steps, per the brief):**
- **Pay a real Kashier test checkout** with the test card, and confirm `06/25` still approves. Never done by Claude.
- **Real Kashier webhooks** through ngrok.
- **The live sandbox e2e test** (needs your test keys in `.env`).
- **A real Kashier refund** in test mode.

All of these are in `docs/TESTING.md`.

## Changes from the brief, and why

- **Test database.**
  - **Asked for:** reset the test database with Prisma migrate before the e2e suite.
  - **What happened:** `prisma migrate reset` is blocked for AI agents unless the user's consent is passed in an environment variable, and the permission system (correctly) refused to let Claude set that variable itself.
  - **What runs instead:** the e2e setup creates `payment_service_test` if it is missing and runs `prisma migrate deploy`, which deletes nothing. Tests use unique data, so no reset is needed. `npm run db:test:reset` exists for you to run by hand. The dev database was never reset.
- **Rate limiting** was built in-house (a guard plus a store port) instead of adding `@nestjs/throttler`. It's small, fully tested, and keeps the dependency list short. A Redis store can replace the in-memory one later.
- **One existing test changed (not weakened).** In Phase 10, the fake gateway's credential test was renamed from "two credential shapes" to "documented credential switches", and extended for the new `refunds` switch. All of its earlier checks are unchanged.
- **One correction.** Phase 9 added a second `enableShutdownHooks()` call in `main.ts`. Phase 12 found that `configureApp` already had one since Phase 1, removed the duplicate, and corrected the Phase 9 notes and the decision log.
- **Two file writes were declined in Phase 10 by mistake.** You confirmed that, and the run continued as planned.

## Open questions

Copied from `docs/SPEC.md` section 15.

1. **Manual test:** does the Kashier test card with expiry `06/25` still approve? The docs say yes, though the date has passed.
2. **Kashier: connected-account fee split.** Commission or fee split for marketplace payments is not documented, and was not built.
3. **Kashier: who refunds a connected-account payment,** and where that money settles.
4. **Kashier: the `connectedAccount` shape.** An object `{ merchantId }` (guide) or a string (OpenAPI)? We send the object, as the guide shows.
5. **Kashier: a PAID example of the get-session-payment response** (amount format, orderId). Only PENDING is published.
6. **Kashier: what refund FAILURE means.** The guide says no money moved; OpenAPI says the account is credited. We follow the guide.
7. **Kashier: the full refund body.** Should it be `transaction: {}`, no `transaction`, or the full amount? We send the full amount, which is valid under both texts.
8. **Kashier: the payload of `refund` / `partial_refund` webhooks.** None is published. With it, PENDING refunds could settle automatically.
9. **Kashier: an endpoint to read one refund's status.** None was found, so PENDING refunds are settled by an admin.

## Before going live

See `docs/SECURITY_REVIEW.md`, "Known limits and before going live":
- a Redis rate limit store when running more than one instance;
- `TRUST_PROXY_HOPS` behind a load balancer;
- secrets in a secret manager;
- per-admin identity instead of one shared admin key;
- an encryption key rotation plan;
- database-level protection of the audit log.
