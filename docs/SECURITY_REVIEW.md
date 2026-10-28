# Security review (v1)

Checked on 2026-10-28 against `docs/SPEC.md` section 8, point by point.

Each point gives:
- the rule;
- where it is built (file paths from the project root);
- which test proves it.

The last section lists known limits and what to do before going live.

**Status:**
- **Done:** built and tested.
- **Done, with limits:** built, with a limit described below.

---

## 1. Client app authentication

**Status:** Done.

**Rule:**
- API keys are shown once and stored only as a SHA-256 hash plus a public prefix.
- Keys can be rotated and revoked; two keys can be active during a rotation.
- Header `x-api-key`; compared in constant time.

**Where:**
- Key format and hashing: `src/modules/client-apps/application/api-key-codec.ts`. The format is `psk_<test|live>_<12 char prefix>_<43 char secret>`, and only the SHA-256 hash and the prefix are stored.
- Rotation rules (at most 2 active keys, rotate, revoke): `src/modules/client-apps/domain/api-key-rules.ts`, and `src/modules/client-apps/application/use-cases/{issue,rotate,revoke}-api-key.use-case.ts`.
- Lookup by prefix, then constant-time hash comparison: `src/modules/client-apps/application/use-cases/authenticate-api-key.use-case.ts`, using `constantTimeEquals` in `src/shared/infrastructure/crypto/hashing.ts`.
- The guard and the Swagger lock: `src/modules/client-apps/interface/api-key.guard.ts`.

**Tests:**
- `api-key-codec.spec.ts` and `api-key-rules.spec.ts`;
- `test/client-apps.e2e-spec.ts` (key shown once, rotation overlap, revoke, wrong key 401);
- Postman "05 Security checks".

## 2. Tenant isolation

**Status:** Done.

**Rule:** every query is scoped by `clientAppId` from the authenticated key, never from the request. A test proves app A cannot read app B's payment.

**Where:**
- `src/modules/payments/application/payment-lookup.ts` (`loadPaymentForClient`): another app's payment, or one of the other mode (a test key asking for a live payment), is "not found".
- Every client use case gets `AuthenticatedClientApp` from the guard (`src/shared/application/authenticated-client-app.ts`). The DTOs have no `clientAppId` field.
- Received test webhooks are listed only for the calling app (`src/modules/notifications/testing/webhook-receiver.controller.ts`).

**Tests:**
- `test/payments.e2e-spec.ts`, "tenant isolation (spec 8.2)": app B can't read, find, retry or cancel app A's payment.
- `test/refunds.e2e-spec.ts`: can't refund another app's payment.
- `test/notifications.e2e-spec.ts`: received webhooks per app.
- Postman: "App B reads app A's payment (expects 404)".

## 3. Secrets at rest

**Status:** Done.

**Rule:**
- Gateway credentials are encrypted with AES-256-GCM, using a master key from env.
- The IV, auth tag and ciphertext are stored.
- A `KeyProvider` interface allows a move to a KMS.
- Credentials are decrypted only for the adapter call, and never logged or returned.

**Where:**
- `src/shared/infrastructure/crypto/encryption.service.ts`: AES-256-GCM, a random 12-byte IV, and associated data (aad) that binds each ciphertext to its record.
- `src/shared/infrastructure/crypto/key-provider.ts`: `KeyProvider`, and `EnvKeyProvider` for `ENCRYPTION_KEY` / `ENCRYPTION_KEY_ID`. The key id is stored with every ciphertext, ready for rotation.
- `src/modules/gateways/infrastructure/encrypted-credentials-cipher.ts`: gateway credentials, with aad = connection id.
- Client webhook signing secrets: `src/modules/client-apps/application/webhook-endpoint-reader.ts`, with aad `client-webhook-endpoint:<id>`.
- Decrypted only right before the gateway call: `src/modules/payments/application/checkout-starter.ts`, `payment-status-sync.ts` and `use-cases/create-refund.use-case.ts`.
- The API never returns credentials: `src/modules/gateways/interface/gateway-connection.dto.ts` only shows which fields are set.
- `ENCRYPTION_KEY` is validated (32 bytes, base64) in `src/config/env.validation.ts`.

**Tests:**
- `encryption.service.spec.ts`: round trip, tamper detection, wrong aad, unknown key id.
- `test/gateway-connections.e2e-spec.ts`: credentials are never in a response, and are encrypted in the database.
- `test/notifications.e2e-spec.ts`: the webhook secret is not in the database row or the audit log.

## 4. Idempotency

**Status:** Done.

**Rule:**
- `POST /payments` and `POST /payments/:id/refunds` need `Idempotency-Key`.
- The same key with the same body returns the stored answer; the same key with a different body gives 422.

**Where:**
- `src/shared/interface/idempotency/idempotency.interceptor.ts`, with the `@Idempotent()` decorator. It stores the key, clientAppId, a request hash (canonical JSON, `canonical-json.ts`) and the response.
- 409 while the first request is still running.
- Gateway failures (502) are stored too, so a retry with the same key doesn't create a second checkout.
- Storage: `src/shared/infrastructure/idempotency/prisma-idempotency.store.ts`. Records are kept 24 hours (`IDEMPOTENCY_RETENTION_HOURS`, cleanup job).

**Tests:**
- `canonical-json.spec.ts`;
- `test/payments.e2e-spec.ts` (replay, 422 on a changed body, 400 without a key, in progress);
- `test/refunds.e2e-spec.ts` (refund replay);
- Postman replays in "01" and "03".

## 5. Uniqueness

**Status:** Done.

**Rule:** a unique constraint on `(clientAppId, externalOrderId)`.

**Where:**
- `prisma/schema.prisma`, model `Payment`, with `@@unique([clientAppId, externalOrderId])`.
- `src/modules/payments/infrastructure/prisma-payment.repository.ts` turns the violation into 409 `DUPLICATE_EXTERNAL_ORDER_ID`.

**Tests:**
- `test/payments.e2e-spec.ts`;
- Postman "Second payment for the same order".

## 6. Inbound webhooks

**Status:** Done.

**Rule:**
- Store the raw event first, verify the signature, deduplicate, then process.
- Check again with `getPaymentStatus` before SUCCEEDED.
- Invalid signatures are logged without secrets and rejected.

**Where:**
- `src/modules/provider-webhooks/application/handle-provider-webhook.use-case.ts`:
  1. store (card numbers masked);
  2. resolve the connection from the URL;
  3. verify;
  4. parse;
  5. dedupe;
  6. second check through `PaymentStatusSync.syncAttempt`.

  The dedupe key is claimed only after a verified, fully handled event, so a forged event can't block the real one.
- Kashier signature (sorted `signatureKeys`, strict encoding, HMAC-SHA256 with the Payment API Key, constant-time comparison): `src/modules/gateways/providers/kashier/kashier-webhook.ts`.
- Raw store: `src/modules/provider-webhooks/infrastructure/prisma-provider-webhook-event.repository.ts`.

**Tests:**
- `kashier-webhook.spec.ts`: the documented test vector;
- `test/webhooks.e2e-spec.ts`: valid, broken signature 401, duplicate 409, the second check fails 503, unknown order ignored;
- Postman "04 Webhook simulator".

## 7. Outbound webhooks to client apps

**Status:** Done.

**Rule:**
- Each app has a URL and its own signing secret.
- The signature is HMAC-SHA256 over `timestamp.body`, with the headers `x-payment-signature`, `x-payment-timestamp` and `x-payment-event-id`.
- Retries with backoff, delivery records, and a manual resend.

**Where:**
- Signature: `src/modules/notifications/application/webhook-signature.ts`.
- Sending: `src/modules/notifications/infrastructure/http-webhook-sender.ts`. Redirects are not followed, there is a timeout, and the secret comes from encrypted storage.
- Relay: `src/modules/notifications/application/outbox-relay.ts`. It claims with `FOR UPDATE SKIP LOCKED` and a lease, retries 30 s doubling up to 1 hour, and marks the event FAILED after `OUTBOX_MAX_ATTEMPTS`.
- Admin list and resend: `src/modules/notifications/interface/admin-webhook-deliveries.controller.ts`.
- URL rules (https only, no credentials in the URL): `src/modules/client-apps/domain/webhook-url.ts`.

**Tests:**
- `webhook-signature.spec.ts` (including replay);
- `http-webhook-sender.spec.ts`;
- `outbox-relay.spec.ts`;
- `test/notifications.e2e-spec.ts` (including concurrent relays never sending twice);
- Postman delivery checks.

## 8. Amount integrity

**Status:** Done.

**Rule:** a success with a different amount or currency goes to REQUIRES_REVIEW. It never succeeds automatically.

**Where:** `src/modules/payments/domain/payment.ts`, `applySuccess`:
- an amount mismatch, a missing amount, success after cancel and a double charge each go to `moveToReview`;
- each emits `PaymentRequiresReview`, which reaches the client app as `payment.requires_review`.

An admin then resolves the payment (`src/modules/payments/application/use-cases/resolve-payment-review.use-case.ts`).

**Tests:**
- `payment.spec.ts` (every review reason);
- `test/payments.e2e-spec.ts` (different paid amount);
- `test/refunds.e2e-spec.ts` (review resolution);
- Postman "06".

## 9. Concurrency

**Status:** Done.

**Rule:** a webhook and the reconciliation job can never both apply the same transition.

**Where:**
- Optimistic locking with a `version` column: `src/modules/payments/infrastructure/prisma-payment.repository.ts` (`save`, an `updateMany` on id and version).
- Reload and retry: `retryOnConcurrentModification` in `src/modules/payments/application/payment-lookup.ts`.
- Applying the same outcome twice changes nothing (`Payment.applyAttemptOutcome`).
- Refunds are reserved before the gateway call, so concurrent refunds can never exceed the amount.
- Job claims use `FOR UPDATE SKIP LOCKED`.

**Tests:**
- `test/payment-repository.e2e-spec.ts` (stale version rejected);
- `test/refunds.e2e-spec.ts` (three refunds at once);
- `test/notifications.e2e-spec.ts` (three relays at once).

## 10. Return URL safety

**Status:** Done.

**Rule:** a `returnUrl` outside the app's allowed origins is rejected (no open redirects).

**Where:**
- Origin parsing and exact matching (scheme, host and port; http only for localhost): `src/modules/client-apps/domain/return-origin.ts`.
- The check at payment creation: `src/modules/payments/application/use-cases/create-payment.use-case.ts`, which returns 422 `RETURN_URL_NOT_ALLOWED`.
- The checkout return page only ever redirects to the stored, already checked `returnUrl`: `src/modules/payments/interface/checkout-return.controller.ts`.

**Tests:**
- `return-origin.spec.ts`;
- `test/payments.e2e-spec.ts`;
- Postman "returnUrl outside the allowlist".

## 11. General

**Status:** Done, with limits.

| Item | Where | Test |
|---|---|---|
| helmet | `src/configure-app.ts` | `test/http-pipeline.e2e-spec.ts` |
| Rate limiting per API key (and per IP without a key, admin key on its own) | `src/shared/interface/rate-limit/rate-limit.guard.ts`, `src/shared/application/rate-limiter.ts`, `src/shared/infrastructure/rate-limit/in-memory-rate-limit.store.ts`; 429 `TOO_MANY_REQUESTS` with `retry-after` | `rate-limiter.spec.ts`, `test/rate-limit.e2e-spec.ts`, Postman "Responses carry rate limit headers" |
| Body size limit (JSON only) | `src/configure-app.ts` (`BODY_LIMIT`), `src/shared/interface/errors/body-parser-errors.middleware.ts` | `test/http-pipeline.e2e-spec.ts` |
| No stack traces or internal messages in responses | `src/shared/interface/filters/all-exceptions.filter.ts`: unknown errors become `INTERNAL_ERROR` with a generic message | `all-exceptions.filter.spec.ts` |
| Log redaction (`authorization`, `api-key`, `x-api-key`, `x-admin-key`, credentials, secrets) | `src/shared/infrastructure/logger/pino-options.ts` (`REDACTED_PATHS`) | `pino-options.spec.ts` |
| Card-like numbers masked (Luhn) in logs and stored gateway answers | `src/shared/infrastructure/logger/card-number-mask.ts`, `src/modules/payments/infrastructure/redact-provider-response.ts` | `card-number-mask.spec.ts`, `redact-provider-response.spec.ts` |
| CORS disabled | `src/configure-app.ts` (never enabled) | `test/http-pipeline.e2e-spec.ts` |
| Correlation id on every request, response and log line | `src/shared/interface/correlation/correlation-id.middleware.ts` | `test/http-pipeline.e2e-spec.ts`, every Postman request |
| Swagger off in production by default, basic auth outside local | `src/config/env.validation.ts` (`SWAGGER_ENABLED` default), `src/shared/interface/swagger/basic-auth.middleware.ts` | `env.validation.spec.ts`, `test/docs.e2e-spec.ts` |
| Fake gateway and test receiver never in production | `src/config/env.validation.ts` (refuses `FAKE_PROVIDER_ENABLED=true` in production), `src/app.module.ts` (`ConditionalModule`) | `env.validation.spec.ts` |
| Client IP behind a load balancer | `TRUST_PROXY_HOPS`, set in `src/configure-app.ts` | `test/rate-limit.e2e-spec.ts` |

## 12. Admin endpoints

**Status:** Done, with limits.

**Rule:**
- A separate admin key from env protects the admin endpoints.
- Every admin action is audit logged: who, what, when, before and after, with secrets masked.

**Where:**
- `src/shared/interface/auth/admin-key.guard.ts`: constant-time comparison against `ADMIN_KEY` (at least 32 characters, `env.validation.ts`).
- `src/shared/interface/auth/admin-auth.decorator.ts`: the guard, the Swagger lock, and `x-admin-actor`.
- Audit: `src/modules/audit/infrastructure/prisma-audit-trail.ts`, with masking by `mask-secrets.ts`. The audit entry is written in the same transaction as the change, so there is never a change without its entry.
- Audited actions:
  - client apps, keys and origins;
  - gateway connections;
  - webhook endpoints;
  - webhook resends;
  - review resolutions;
  - pending refund settlements.

**Tests:**
- `mask-secrets.spec.ts`;
- `test/client-apps.e2e-spec.ts` (audit entries, masked);
- `test/notifications.e2e-spec.ts` and `test/refunds.e2e-spec.ts` (audit entries);
- the docs guard: every admin route uses the admin key.

---

## Not covered by section 8, but checked

- **No card data.** The service only uses hosted checkouts. It never sees a card number, so PCI DSS scope stays minimal (SAQ A style). Card-like numbers in gateway answers are masked before storage or logging anyway.
- **Gateway calls** always have a timeout.
  - Only GETs are retried; a POST or PUT is never retried, so there are no duplicate checkouts or refunds.
  - Error messages name the host only, never the full URL.
- **Refunds with an unknown outcome** (timeout or 5xx) stay PENDING, with their amount reserved. They are never marked failed, so a customer can't be refunded twice.

## Known limits and before going live

1. **Rate limiting is per instance.** The in-memory store counts per process, so with N instances the effective limit is N times the setting. Before scaling out, implement `RateLimitStore` with Redis (`src/shared/application/rate-limit-store.ts`).
2. **Set `TRUST_PROXY_HOPS`** to the real number of load balancers. With 0 behind a load balancer, every caller without a key shares one IP bucket.
3. **One shared admin key.** `x-admin-actor` is self-declared, not authenticated. For several admins, put the admin API behind SSO or a gateway with per-person identity, or add per-admin keys. Rotate `ADMIN_KEY` by redeploying.
4. **Encryption key rotation.** Ciphertexts carry a key id, but `EnvKeyProvider` holds one key. To rotate:
   1. add a provider that knows the old and new keys;
   2. re-encrypt;
   3. remove the old key.

   A cloud KMS can implement `KeyProvider`.
5. **Client webhook URLs** must be https, but private network addresses are not blocked. Only admins can set them. If client apps could ever set their own URL, add an outbound allowlist or block private ranges (SSRF).
6. **The audit log** is append-only in code, but not enforced in the database. For stricter compliance, revoke UPDATE and DELETE on `audit_logs` for the app's database user.
7. **Secrets in env.** `ADMIN_KEY`, `ENCRYPTION_KEY` and Kashier test keys belong in a secret manager in production, never in files. `.env.example` has empty placeholders only.
8. **Kashier open questions** are in `docs/SPEC.md` section 15:
   - refund FAILURE meaning;
   - refund webhooks;
   - the connected-account fee split.
