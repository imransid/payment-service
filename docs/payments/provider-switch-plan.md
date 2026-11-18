# Provider switching and Telr: audit and plan

- **Date:** 2026-11-17
- **Branch audited:** `build/phases-2-12` (last commit `5c8854d`)
- **Status:** approved and implemented on 2026-11-18 (steps 1 to 10). Where the code differs from this plan, see "Implementation notes" at the end.
- **How to read references:** `path:line` is relative to the repo root. "not found" means I looked and it does not exist.
- **Telr facts:** checked on docs.telr.com on 2026-11-17 (pages listed in the appendix). No Telr API was called.

---

# Phase 1: Audit

## 1. Map

### Folders

| Folder | What it holds |
|---|---|
| `src/main.ts`, `src/configure-app.ts` | App start, HTTP setup (helmet, JSON body parser, raw body, versioning). |
| `src/app.module.ts` | Root module, imports every module below (`src/app.module.ts:27-44`). |
| `src/config/` | Env validation (`env.validation.ts`) and the typed `AppConfig`. |
| `src/shared/domain/` | `Money`, `Currency`, `DomainError`, `Clock`, `AggregateRoot`. Pure TypeScript. |
| `src/shared/application/` | Small ports: `UnitOfWork`, `IdempotencyStore`, `RateLimitStore`, `SecretCipher`, audit context. |
| `src/shared/infrastructure/` | Prisma, crypto (AES-256-GCM), `HttpClient`, pino logger, job scheduler, rate limit store. |
| `src/shared/interface/` | Guards, error filter, idempotency interceptor, correlation id, Swagger setup. |
| `src/modules/*` | One folder per NestJS module (table below). |
| `src/generated/prisma/` | Generated Prisma client (gitignored, `.gitignore:21`). |
| `prisma/` | `schema.prisma` and one migration (`prisma/migrations/20261028140000_init`). |
| `test/` | E2E suites, Kashier fixtures, a fake Kashier API, test utils. |
| `postman/` | Collection, environments, generator script. |
| `docs/` | SPEC, build report, testing guide, security review, "add a gateway" guide, learning notes. |
| `pay.json` | Empty file, untracked (git status). Not used by anything. |

### NestJS modules and layers

| Module | Domain | Application | Infrastructure | Interface |
|---|---|---|---|---|
| health | none | none | none | `GET /health`, `GET /health/ready` |
| client-apps | API key rules, return origin, webhook URL rules | use cases (create app, keys, origins, webhook endpoint) | Prisma repository | admin controllers, `ApiKeyGuard` |
| gateways | `gateway-selection.ts` (pure selection rules) | `PaymentProviderPort`, `ProviderRegistry`, `GatewaySelector`, connection use cases | Prisma repository, credentials cipher | admin connection CRUD, `GET /v1/admin/providers` |
| gateways/providers/kashier | none | none | the Kashier adapter (all Kashier code) | none |
| gateways/providers/fake | none | none | fake adapter (testing only) | `testing/fake-gateway` routes |
| payments | `Payment` aggregate, attempts, refunds, state machine, events, repository port | create, retry, cancel, refund, review use cases, `CheckoutStarter`, `PaymentStatusSync` | Prisma repository, response redaction | payments, refunds, checkout return, admin payments |
| provider-webhooks | none | `HandleProviderWebhookUseCase`, event repository port | Prisma event repository | `POST /v1/webhooks/:provider/:connectionId` |
| notifications | none | outbox relay, signature, retry schedule | HTTP sender, relay job, Prisma outbox | admin deliveries, test receiver |
| reconciliation | none | `ReconciliationJob`, repository port | Prisma claim query, schedule | none |
| cleanup | none | cleanup job | Prisma cleanup, schedule | none |
| audit | none | `AuditTrail` port | Prisma audit trail, secret masking | `GET /v1/admin/audit-logs` |

The domain layer imports nothing from NestJS, Prisma or a provider. Example: `src/modules/payments/domain/payment.ts:1-11` only imports shared domain code.

## 2. Payment flow today (Kashier)

### 2.1 Create to "paid"

1. **Request.** `POST /v1/payments` hits `PaymentsController.create` (`src/modules/payments/interface/payments.controller.ts:53-130`).
2. **Auth.** `ApiKeyGuard` reads `x-api-key`, finds the client app and the key's mode (test or live), and puts it on the request (`src/modules/client-apps/interface/api-key.guard.ts:32-47`).
3. **Idempotency.** `Idempotency-Key` is required. The request hash is stored; the same key with another body gets 422 (`src/shared/interface/idempotency/idempotency.interceptor.ts:56-77`).
4. **Use case.** `CreatePaymentUseCase.execute` (`src/modules/payments/application/use-cases/create-payment.use-case.ts:42-94`):
   - checks `returnUrl` against the app's allowlist (`:46-54`);
   - builds `Money` from minor units (`:56`);
   - asks `GatewaySelector` for the connections to try (`:57-63`);
   - creates the `Payment` in status CREATED (`:65-90`) and stores it (`:91`);
   - starts the checkout (`:92`).
5. **Selection.** `GatewaySelector.select` loads the app's connections (`src/modules/gateways/application/gateway-selector.ts:29-39`). `selectGatewayConnections` keeps enabled connections of the key's mode with a known adapter, filters by requested provider, currency and connected accounts, sorts by priority, and returns the primary plus fallbacks (`src/modules/gateways/domain/gateway-selection.ts:41-90`).
6. **Checkout.** `CheckoutStarter.start` (`src/modules/payments/application/checkout-starter.ts:32-119`):
   - picks the adapter by the connection's provider name (`:43`);
   - uses a new attempt id as the order reference at the gateway (`:44`, `:53-54`);
   - sets the return URL `/v1/checkout/return/:attemptId` and the webhook URL `/v1/webhooks/:provider/:connectionId` (`:64-65`);
   - decrypts the credentials only for this call (`:70`);
   - on success, `payment.startAttempt` stores the attempt with provider, connection id and session id, and the payment becomes PENDING (`:72-83`, `src/modules/payments/domain/payment.ts:303-318`);
   - on a retryable error, records a failed attempt and tries the next fallback (`:86-104`);
   - saves, then answers 502 `PROVIDER_UNAVAILABLE` if nothing worked (`:107-118`).
7. **Kashier call.** `KashierPaymentProvider.createCheckout` builds the body (amount as `"100.00"`, `order` = attempt id, `merchantRedirect`, `serverWebhook` only for https) and posts `POST /v3/payment/sessions` (`src/modules/gateways/providers/kashier/kashier.provider.ts:82-136`). It returns `_id` as session id and `sessionUrl` as checkout URL (`:124-135`).
8. **Save.** The repository writes the payment, attempts and outbox events in one transaction, with optimistic locking on `version` (`src/modules/payments/infrastructure/prisma-payment.repository.ts:43-80`, `:84-101`, outbox at `:234`).
9. **Customer returns.** Kashier sends the browser to `GET /v1/checkout/return/:attemptId` (`src/modules/payments/interface/checkout-return.controller.ts:29-69`). Query parameters are ignored. It calls `PaymentStatusSync.syncAttempt` (`:53`).
10. **Status check.** `syncAttempt` loads the attempt's own connection and adapter and calls `getPaymentStatus` (`src/modules/payments/application/payment-status-sync.ts:28-53`). Kashier calls `GET /v3/payment/sessions/{id}/payment`, refuses a session of another order, maps the status and reads the paid amount (`kashier.provider.ts:139-186`).
11. **Apply.** `toOutcome` (`payment-status-sync.ts:77-88`) feeds `Payment.applyAttemptOutcome` (`payment.ts:325-341`). `applySuccess` checks double charge, paid after cancel, amount and currency, then moves to SUCCEEDED and emits `PaymentSucceeded` (`payment.ts:343-395`).
12. **Redirect.** 303 to the app's `returnUrl` with `paymentId` and `status` (`checkout-return.controller.ts:64-68`).
13. **Client webhook.** The outbox relay sends `payment.succeeded` to the client app, signed (`src/modules/notifications/application/outbox-relay.ts:47`).

### 2.2 Webhook

1. `POST /v1/webhooks/:provider/:connectionId`, public route, reads `req.rawBody` (`src/modules/provider-webhooks/interface/provider-webhooks.controller.ts:33-69`).
2. `HandleProviderWebhookUseCase.execute` (`src/modules/provider-webhooks/application/handle-provider-webhook.use-case.ts:48-160`):
   - finds the connection from the URL (`:49-51`);
   - stores the raw event first (`:52-56`);
   - 404 if the connection is unknown or its provider does not match (`:58-68`);
   - verifies the signature with that connection's credentials, 401 if invalid (`:70-86`). Kashier: HMAC-SHA256 of sorted `signatureKeys` with the Payment API Key (`src/modules/gateways/providers/kashier/kashier-webhook.ts:42-73`);
   - parses into a `NormalizedProviderEvent` (`:88-98`, Kashier `kashier-webhook.ts:91-126`);
   - duplicate dedupe key: answers 409 (`:100-108`, controller `:62-68`);
   - finds the attempt by order reference and requires it to belong to this connection (`:110-123`);
   - refund events are stored and ignored (`:124-133`);
   - second check: `syncAttempt` asks Kashier for the real status (`:135-150`). If Kashier cannot be reached: 503 and the event is FAILED;
   - claims the dedupe key only at the end (`:152-159`).

### 2.3 Status check

- There is **no client endpoint that calls the gateway**. `GET /v1/payments/:id` reads the database only (`payments.controller.ts:152-166`, `src/modules/payments/application/use-cases/get-payment.use-case.ts`).
- The gateway's status API is called from four places, all through the attempt's own provider and connection:
  1. the return page (`checkout-return.controller.ts:53`);
  2. webhooks (`handle-provider-webhook.use-case.ts:136`);
  3. reconciliation (`src/modules/reconciliation/application/reconciliation.job.ts:79`);
  4. refunds, to find a missing gateway order id (`src/modules/payments/application/use-cases/create-refund.use-case.ts:170-189`).

### 2.4 Refund

1. `POST /v1/payments/:paymentId/refunds` (`src/modules/payments/interface/refunds.controller.ts:36-43`).
2. `CreateRefundUseCase.execute` (`create-refund.use-case.ts:57-68`):
   - **reserve:** `payment.requestRefund` saves a PENDING refund first (`payment.ts:450-496`). The provider and connection come from the succeeded attempt (`create-refund.use-case.ts:106-121`). Capabilities are checked (`:108-112`, `src/modules/payments/application/refund-policy.ts:8-25`);
   - **ask the gateway:** `provider.refund` with `providerOrderId` and `providerTransactionId` (`:133-167`). Kashier: `PUT /v3/payment/refund/{orderId}` (`kashier.provider.ts:197-248`), answer parsed in `kashier-refund.ts:35-70`;
   - **settle:** SUCCEEDED, FAILED, or PENDING with a reference (`:191-218`). A timeout or 5xx leaves it PENDING for an admin (`:161-165`).

## 3. Provider seam

**Yes, there is a port.** `PaymentProviderPort` (`src/modules/gateways/application/payment-provider.port.ts:120-143`):

| Method | Input | Output |
|---|---|---|
| `name` | none | `string` (`:121`) |
| `capabilities()` | none | `ProviderCapabilities`: refunds, partialRefunds, connectedAccounts, currencies, methods, credentialFields (`:13-24`) |
| `validateCredentials(input)` | `unknown` | `DecryptedCredentials` (`:27`) |
| `createCheckout(input, creds)` | `CreateCheckoutInput` (`:36-51`) | `CheckoutResult` (`:53-59`) |
| `getPaymentStatus(input, creds)` | `StatusInput` (`:61-67`) | `ProviderPaymentStatus` (`:69-78`) |
| `refund(input, creds)` | `RefundInput` (`:80-88`) | `ProviderRefundResult` (`:95-101`) |
| `verifyWebhook(rawBody, headers, creds)` | `Buffer`, `WebhookHeaders` | `boolean` |
| `parseWebhook(body)` | `unknown` | `NormalizedProviderEvent` (`:106-118`) |

Normalized statuses: `PENDING | SUCCEEDED | FAILED | EXPIRED | CANCELLED` (`:10-11`). Errors: `ProviderRequestError` with `retryable` (`src/modules/gateways/application/provider-request.error.ts:7-17`).

**How Kashier is wired.** A Nest factory provider per adapter, then a `ProviderRegistry` built from the list (`src/modules/gateways/gateways.module.ts:32-56`). The registry maps name to adapter and refuses duplicate names (`src/modules/gateways/application/provider-registry.ts:8-42`). Callers ask `registry.get(name)`.

**How the provider is chosen today.** From the database, per client app, per mode:
- each client app has gateway connections with `provider`, `mode`, `isEnabled`, `priority`, `isFallback`, `supportedCurrencies` and encrypted credentials (`prisma/schema.prisma:111-138`);
- the selection rules (section 2.1, step 5) pick the connection;
- a client may name a provider in the request (`src/modules/payments/interface/payment.dto.ts:130-135`, retry `:152-157`).
- There is **no global default provider** in env: `src/config/env.validation.ts:66-282` has no provider variable (not found).

## 4. Kashier leaks

Search: every `kashier` mention in `src/` outside `src/modules/gateways/providers/kashier/` (plus a manual read of the webhook, HTTP and config code for Kashier-shaped assumptions).

**Result:** no Kashier imports, field names, hashing or status strings outside the adapter, except the registration in `gateways.module.ts`. What leaks is mostly **assumptions** that fit Kashier and not Telr.

| file:line | What leaks | Why it matters |
|---|---|---|
| `src/configure-app.ts:16`, `:32` | Only a JSON body parser; raw body kept only for JSON. | Telr's webhook is a POST that looks form-encoded (PHP sample reads `$_POST`). Today it would arrive with no body and no raw body. **Blocker.** |
| `src/modules/payments/application/checkout-starter.ts:65`, `src/modules/gateways/interface/admin-gateway-connections.controller.ts:247`, `src/modules/provider-webhooks/application/handle-provider-webhook.use-case.ts:49-51`, `:116` | Webhook URL contains the connection id; the handler only accepts attempts of that connection. | Fits Kashier (`serverWebhook` per session). Telr's Transaction Advice URL is set once per store in Merchant Admin, and test and live use the same store. One URL cannot point at two connections. **Blocker.** |
| `src/modules/provider-webhooks/interface/provider-webhooks.controller.ts:25-26`, `:62-68` | A duplicate webhook answers 409. | Kashier treats 409 as "received". Telr wants HTTP 200, otherwise it retries. |
| `src/modules/gateways/application/payment-provider.port.ts:10-11` | No "on hold" status. | Telr can authorise and hold a payment for review. Mapped to PENDING, reconciliation would mark it EXPIRED after checkout expiry plus 5 minutes (`src/modules/reconciliation/application/reconciliation.job.ts:83-92`). |
| `src/shared/infrastructure/http/http-client.ts:50`, `:58-60` | Only GET is retried; bodies are sent as JSON by default. | Telr's status call is a POST (read-only), so it is never retried. Telr refunds are XML (the client can already send a raw string body with a header override, `:61-64`). |
| `src/shared/infrastructure/logger/pino-options.ts:14-24`, `src/modules/payments/infrastructure/redact-provider-response.ts:5-6` | Secret key lists are shaped by Kashier names (`secretKey`, `apiKey`). | Telr's key field is `authkey` (and `key` in the Remote API). Neither list catches it. Security risk if a Telr body is ever logged or stored. |
| `src/modules/payments/application/use-cases/create-refund.use-case.ts:142-144`, `:170-189` | The refund path looks up only a missing **order id**. | Telr refunds need the original **transaction ref**. The use case already passes `providerTransactionId` (`:145`), but nothing fills it today. |
| `src/modules/payments/interface/payment.dto.ts:131`, `:153`, `src/modules/gateways/interface/gateway-connection.dto.ts:27` | Swagger `enum: ['kashier', 'fake']`. | Docs only (validation is `@IsString`, `payment.dto.ts:133-135`), but Swagger would show `telr` as invalid. |
| `src/modules/gateways/interface/gateway-connection.dto.ts:19-23`, `:192-196` | Kashier-only credential example and webhook URL comment. | Docs only. |
| `src/modules/provider-webhooks/interface/provider-webhooks.controller.ts:39`, `:41` | Swagger text names `x-kashier-signature`. | Docs only. |
| `src/modules/payments/domain/payment.ts:27`, `src/modules/gateways/application/payment-provider.port.ts:49`, `prisma/schema.prisma:172`, `:210` | Comments say "Kashier: connected account MID", "Kashier: kashierOrderId". | Comments only. Column names are generic. |
| `src/modules/payments/interface/admin-payments.controller.ts:108-160`, `src/modules/payments/interface/admin-payment.dto.ts:66`, `:77`, `:145`, `:170` | Swagger examples mention the Kashier dashboard. | Docs only. |
| `.env.example:96-98` | `KASHIER_TEST_SECRET_KEY`, `KASHIER_TEST_API_KEY`, `KASHIER_TEST_MERCHANT_ID`. | Used only by the optional live test (`test/kashier-live.e2e-spec.ts`). The app never reads them. Fine. |

Not found outside the adapter: Kashier status strings, Kashier hashing, Kashier DB enums, Kashier routes.

## 5. Data model

Models and enums (all in `prisma/schema.prisma`):

| Model or enum | Lines | Notes |
|---|---|---|
| `PaymentMode` enum | `:22-25` | TEST, LIVE. |
| `GatewayConnection` | `:111-138` | Per client app. `provider` is a plain string (`:115`), credentials in 4 encrypted columns (`:126-129`). |
| `PaymentStatus` enum | `:144-154` | 9 statuses. |
| `Payment` | `:156-191` | No provider column. Unique `(clientAppId, externalOrderId)` (`:187`). |
| `AttemptStatus` enum | `:193-199` | PENDING, SUCCEEDED, FAILED, EXPIRED, CANCELLED. |
| `PaymentAttempt` | `:202-234` | `gatewayConnectionId` (`:205`, FK `Restrict` `:228`), `provider` (`:206`), `providerReference` unique (`:208`), `providerSessionId` (`:209`, index `:231`), `providerOrderId` (`:211`), `providerTransactionId` (`:212`), paid amount (`:217-218`), `lastCheckedAt` (`:223`). |
| `RefundStatus` enum, `Refund` | `:236-262` | `attemptId` (`:245`), `providerRefundId` (`:250`), `isExternal` (`:254`). |
| `WebhookEventStatus` enum, `ProviderWebhookEvent` | `:268-298` | `provider` (`:279`), `gatewayConnectionId` (`:280`), `dedupeKey` unique (`:286`), raw `payload` (`:290`). |
| `IdempotencyRecord` | `:368-385` | Unique `(clientAppId, key)` (`:382`). |
| `AuditLog` | `:388-403` | actor, action, before, after. |

**Does each payment store its provider?** Yes, **per attempt**, not per payment. Every attempt stores `provider`, `gatewayConnectionId` and `providerReference` when it is created (`checkout-starter.ts:72-83`), and the gateway's ids as they become known (`src/modules/payments/domain/payment-attempt.ts:84-92`). This is the right level: one payment can have attempts at two providers (retry with a switch, `payments.controller.ts:168-196`).

**Unique constraints:** `ApiKey.prefix` (`:55`), `ClientWebhookEndpoint.clientAppId` (`:75`), `AllowedReturnOrigin (clientAppId, origin)` (`:102`), `Payment (clientAppId, externalOrderId)` (`:187`), `PaymentAttempt.providerReference` (`:208`), `ProviderWebhookEvent.dedupeKey` (`:286`), `IdempotencyRecord (clientAppId, key)` (`:382`).

Not found: a unique on `(provider, providerSessionId)`, a provider settings table, a routing rules table.

## 6. Money

- **Domain:** integer minor units plus `Currency`, never floats (`src/shared/domain/money.ts:9-24`). Amounts are safe integers in the domain and `BigInt` in the database (`prisma/schema.prisma:162`, `:217`, `:246`; decision `docs/SPEC.md:354`).
- **Currency:** ISO 4217 code checked against Node's list, with minor units from a hand-written table (BHD, KWD, OMR, JOD have 3 decimals; JPY has 0) (`src/shared/domain/currency.ts:6-53`).
- **Kashier out:** `amount.toMajorString()` gives `"100.00"` (`money.ts:56-61`, used at `kashier.provider.ts:90`).
- **Kashier in:** `Money.fromMajorString` parses `"100.00"` and refuses extra decimals (`money.ts:34-53`, used at `kashier.provider.ts:309-324`).
- **Kashier refund:** `Number(amount.toMajorString())` sends a JSON number in major units (`kashier-refund.ts:23`). A float conversion, but safe for 2-decimal values. Inside the adapter only.
- **Currency per connection:** `supportedCurrencies` must be a subset of the adapter's currencies (`src/modules/gateways/application/connection-rules.ts:5-28`). Selection filters on it (`gateway-selection.ts:64-72`).
- **Amount check:** a success with a different amount or currency, or no amount, goes to REQUIRES_REVIEW (`payment.ts:371-378`).

## 7. Webhooks

| Topic | Today | Reference |
|---|---|---|
| Route | `POST /v1/webhooks/:provider/:connectionId` (one route for all providers) | `provider-webhooks.controller.ts:33` |
| Signature | Adapter's `verifyWebhook` with the URL connection's credentials, on raw bytes | `handle-provider-webhook.use-case.ts:75`, `kashier-webhook.ts:42-73` |
| Raw body | `rawBody: true`, JSON parser only | `src/configure-app.ts:14-16`, `:32` |
| Stored first | Yes, card numbers masked, before verification | `handle-provider-webhook.use-case.ts:52-56`, `src/modules/provider-webhooks/infrastructure/prisma-provider-webhook-event.repository.ts:14-29` |
| Duplicates | Dedupe key `kashier:<transactionId>:<status>`, claimed only after success; duplicates get 409 | `kashier-webhook.ts:123`, `handle-provider-webhook.use-case.ts:100-108`, `:152-159` |
| Trust | Never decides from the webhook: always re-asks the gateway | `handle-provider-webhook.use-case.ts:135-150` |
| Failure | Gateway check fails: event FAILED, answer 503, gateway retries | `:139-149` |
| Response codes | 200 empty; 401 bad signature; 404 unknown endpoint; 409 duplicate; 400 bad payload; 503 check failed | controller `:46-49`, use case `:58-98` |
| Retention | Raw events deleted after `WEBHOOK_EVENT_RETENTION_DAYS` (90) | `env.validation.ts:195-200`, `src/modules/cleanup/infrastructure/prisma-cleanup.repository.ts:23` |
| Rate limit | Public routes limited per IP, 300 per minute | `env.validation.ts:221-226` |

## 8. Statuses

- **Payment statuses:** CREATED, PENDING, SUCCEEDED, FAILED, EXPIRED, CANCELLED, PARTIALLY_REFUNDED, REFUNDED, REQUIRES_REVIEW (`src/modules/payments/domain/payment-status.ts:3-13`).
- **State machine:** a transition table, enforced on every change (`payment-status.ts:20-49`). Business rules live in `Payment` (late success, double charge, review) (`payment.ts:325-426`).
- **Attempt statuses:** PENDING, SUCCEEDED, FAILED, EXPIRED, CANCELLED (`payment-attempt.ts:3-4`).
- **Gateway-cancelled attempt** makes the payment FAILED, not CANCELLED, so the customer can retry (`payment.ts:411-414`, `docs/SPEC.md:378`).
- **Kashier to ours** (`src/modules/gateways/providers/kashier/kashier-status.ts:7-35`):

| Kashier session status | Ours |
|---|---|
| CREATED, OPENED, PENDING, AUTHORIZED | PENDING |
| PAID, REFUND_PENDING, PARTIALLY_REFUNDED, REFUNDED | SUCCEEDED |
| FAILED, REJECTED | FAILED |
| EXPIRED | EXPIRED |
| ABANDONED, VOIDED, REVERSED | CANCELLED |
| anything else | PENDING |

## 9. Config and secrets

- **Env vars:** validated once at boot with class-validator (`src/config/env.validation.ts:66-282`, `:288-315`). Read only through `AppConfig` (`src/config/app-config.ts:27-150`).
- **Per environment:** `APP_ENV` local, staging, production (`env.validation.ts:20-24`). Production refuses the fake gateway (`:335-337`) and non-https `PUBLIC_BASE_URL` (`:342-347`).
- **No gateway credentials in env.** Gateway credentials live **per client app, per mode** in `GatewayConnection`, encrypted with AES-256-GCM and bound to the row id (`prisma/schema.prisma:110-138`, `docs/SPEC.md:371`).
- **Master key:** `ENCRYPTION_KEY` and `ENCRYPTION_KEY_ID` (`env.validation.ts:91-105`).
- **Committed secrets:** none found.
  - `.env` is gitignored (`.gitignore:9`) and not tracked.
  - `.env.example` has empty values for `ADMIN_KEY`, `ENCRYPTION_KEY` and the Kashier test keys (`.env.example:18`, `:23`, `:96-98`).
  - The only key-like string in tracked files is a placeholder webhook secret example (`src/modules/client-apps/interface/admin-webhook-endpoint.controller.ts:65`, copied into `docs/openapi.json`).
  - Low risk, worth knowing: `vitest.config.e2e.ts` holds a fixed test `ENCRYPTION_KEY` and `ADMIN_KEY` for the test database, and `docker-compose.yml:11`, `:18` and `.env.example:90` hold a default local Postgres password. All local or test only.

## 10. Clients

- **Auth:** each client app calls with `x-api-key` (`api-key.guard.ts:21-47`). Keys are stored as SHA-256 hash plus a prefix (`prisma/schema.prisma:49-57`). Each key has a mode, test or live (`src/shared/application/authenticated-client-app.ts:5-11`).
- **Tenant concept:** `ClientApp` is the tenant (`prisma/schema.prisma:31-47`). Every client query is scoped by the key's app id and mode (`src/modules/payments/application/payment-lookup.ts:11-21`).
- **Different merchant accounts per app:** yes. Each app has its own connections and credentials. One app can even have several connections for the same provider.
- **Admins:** one shared `ADMIN_KEY` (`env.validation.ts:85-89`). The optional `x-admin-actor` header names the person in the audit log (`src/shared/interface/auth/admin-key.guard.ts:14`, `:42-45`).

## 11. Reliability

| Topic | Today | Reference |
|---|---|---|
| HTTP client | Native fetch wrapper. Default timeout 15 s. Only GET retried (default 2 extra tries, 200 ms doubling). Errors name the host only. | `src/shared/infrastructure/http/http-client.ts:42-116` |
| Kashier timeouts | Status 8 s with 1 retry; refund 30 s, no retry; create never retried | `kashier.provider.ts:156-158`, `:216` |
| Gateway calls and DB | Checkout calls happen outside DB transactions | `checkout-starter.ts:19` |
| Concurrency | Optimistic locking on `version`, retried 3 times | `prisma-payment.repository.ts:88-95`, `payment-lookup.ts:39-53` |
| Logging | pino with redaction of headers and secret keys, card numbers masked | `src/shared/infrastructure/logger/pino-options.ts:6-56` |
| Jobs | `JobScheduler` (no overlap, `JOBS_ENABLED` switch) runs outbox relay, reconciliation, cleanup | `src/shared/infrastructure/jobs/job-scheduler.ts` |
| Pending re-check | Reconciliation every 120 s; PENDING attempts older than 10 min; each re-checked at most every 10 min; batch 50; `FOR UPDATE SKIP LOCKED` | `reconciliation.job.ts:44-93`, `src/modules/reconciliation/infrastructure/prisma-reconciliation.repository.ts:20-35`, `env.validation.ts:153-179` |
| Expiry | Still pending 5 min after checkout expiry: EXPIRED. Never expires while the gateway cannot be asked. | `reconciliation.job.ts:19-20`, `:83-92` |
| Gap | Reconciliation only claims PENDING attempts. After we mark one EXPIRED, nothing asks the gateway again. | `prisma-reconciliation.repository.ts:25` |

## 12. Tests

**What exists:**
- Unit tests next to the code (`vitest.config.ts:11`). Kashier: `kashier.provider.spec.ts` (exact requests, all status mappings, errors, retries), `kashier-webhook.spec.ts` (documented test vector), `kashier-credentials.spec.ts`. Also selection rules, the payment state machine, money, HTTP client and reconciliation.
- E2E tests run the real Kashier adapter against a fake Kashier API (`test/utils/fake-kashier.ts:24`):
  - webhooks: `test/webhooks.e2e-spec.ts:21-214`;
  - Kashier refunds: `test/refunds.e2e-spec.ts:350-423`;
  - reconciliation with Kashier: `test/jobs.e2e-spec.ts:102-198`.
- Optional live Kashier sandbox test, skipped without keys: `test/kashier-live.e2e-spec.ts:33`.
- Postman collection with a Kashier webhook simulator (`postman/`).

**How to run:** `npm test` (unit), `npm run test:e2e` (needs Docker Postgres), `npm run gate` (everything, plus app and Newman).

**Result today (2026-11-17, Node 24):**

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0, no warnings |
| `npm test` | 33 files, 439 tests passed |
| `npm run test:e2e` | not run (needs the database). Last recorded: 142 passed, 1 skipped (`docs/BUILD_REPORT.md:32`) |

**Gaps:**
- The checkout return page is tested with the fake gateway, not with the Kashier adapter.
- No test proves that old payments keep using their original provider after a switch.
- No shared contract test that every adapter must pass.

## 13. Risks

1. **Webhook routing by connection id** does not fit Telr's one-URL-per-store Transaction Advice. Test and live share the store, and so would staging and production if they share a store.
2. **JSON-only body parser** drops a form-encoded Telr webhook.
3. **No "on hold" status.** A held Telr payment would be expired by reconciliation, and a later accept at Telr would only be seen through a webhook.
4. **409 for duplicates** makes Telr retry.
5. **Credential replacement can move old payments to another merchant account.** `UpdateGatewayConnectionUseCase` replaces credentials without checking the merchant identity (`src/modules/gateways/application/use-cases/update-gateway-connection.use-case.ts:63-68`). Old attempts would then be checked and refunded with the new account.
6. **No deployment-wide kill switch.** Turning a provider off means disabling every app's connection one by one.
7. **Telr's status call is a POST** and is never retried. **Telr errors come with HTTP 200**, so Kashier's "status >= 400" logic must not be copied.
8. **Expiry mismatch.** Kashier receives our `expireAt` (`kashier.provider.ts:88`). Telr has no expiry field, so a Telr order may stay payable after we mark the attempt EXPIRED. Reconciliation then stops asking (`prisma-reconciliation.repository.ts:25`), and Telr retries a webhook only 3 times.
9. **Telr's status response documents no transaction ref**, but refunds need it. It must be captured from the verified webhook.
10. **Secret redaction lists miss `authkey`.**
11. **Telr webhooks carry billing data** (name, address, phone, email). They would be stored for 90 days in the raw event log.
12. **Rate limit:** Telr posts webhooks from its own IPs. A busy hour could pass 300 per minute per IP, and Telr gives up after 3 tries.
13. **Telr refunds need a static outbound IP** and the Remote API switched on by Telr.

## Audit summary

1. **The seam already exists and is good.** There is a provider port, a registry, a selector, encrypted per-app connections, and attempts that remember their provider and connection. Telr is mostly "one new adapter", not a rewrite. Kashier needs only a few small moves.
2. **Switching already works at runtime, per app.** Changing a connection's priority or enabled flag moves new payments, and it is audit-logged. Missing: a deployment-wide kill switch, a "which gateway would be picked" preview, and a guard against swapping credentials to another merchant account.
3. **Webhooks are built for Kashier's shape.** JSON body, one URL per connection, 409 for duplicates. Telr needs form bodies, one URL per store (find the attempt by `tran_cartid`, then verify with that attempt's connection), and 200 for duplicates.
4. **There is no "on hold".** Telr can hold a payment for manual review. Today reconciliation would expire it. We need a pending reason, a rule that never expires a held payment, and a late re-check of expired Telr attempts.
5. **Health is good.** Typecheck, lint and 439 unit tests pass. Kashier is covered by contract and e2e tests. No secrets are committed. E2E was not run here because it needs the database.

---

# Phase 2: Plan

## A. Target design

### A.1 Keep the port, extend it a little

Rafa's draft named `createCheckout`, `getStatus`, `refund`, `verifyAndParseWebhook` and `capabilities`. **Recommendation: keep today's names** (`getPaymentStatus`, `verifyWebhook` plus `parseWebhook`).
- Verify and parse are separate on purpose. The dedupe key is only trusted after the signature check (`docs/SPEC.md:357`, `:397`).
- Renaming would touch Kashier and every caller for no gain.

All changes are additive:

```ts
// src/modules/gateways/application/payment-provider.port.ts (target, changes marked)

export type NormalizedPaymentStatus =
  | 'PENDING'
  | 'ON_HOLD' // NEW: authorised but held for manual review at the gateway. Not paid, not failed.
  | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

/** NEW: how the gateway delivers webhooks. */
export interface WebhookProfile {
  /**
   * 'per-connection-url': we give the gateway our URL per payment or per connection (Kashier serverWebhook).
   * 'per-account-url': one URL per merchant account, set in the gateway's dashboard (Telr Transaction Advice).
   */
  routing: 'per-connection-url' | 'per-account-url';
  /** Status for a duplicate delivery. Kashier accepts 409 as "received"; Telr needs 200. */
  duplicateStatus: 200 | 409;
  /** Body encodings the webhook route must accept for this provider. */
  bodyFormats: readonly ('json' | 'form')[];
}

export interface ProviderCapabilities {
  refunds: boolean;
  partialRefunds: boolean;
  connectedAccounts: boolean;
  currencies: readonly string[];
  methods: readonly string[];
  credentialFields: readonly string[];
  /** NEW: true when the gateway closes the checkout at our expiresAt (Kashier expireAt). */
  enforcesCheckoutExpiry: boolean;
  /** NEW */
  webhook: WebhookProfile;
}

export interface NormalizedProviderEvent {
  // ...existing fields unchanged...
  /**
   * NEW, optional: the gateway's id of the paying transaction, from a VERIFIED webhook.
   * Only set by adapters whose status API does not return it (Telr). Recorded on the attempt for refunds.
   */
  paymentTransactionRef?: string;
}

export interface PaymentProviderPort {
  // ...existing members unchanged...

  /** NEW: the merchant account the credentials belong to (Kashier merchantId, Telr store id). Not secret. */
  accountRef(credentials: DecryptedCredentials): string;

  /**
   * NEW, optional: untrusted look at our order reference in a webhook, BEFORE the signature check.
   * Only used to find the connection whose credentials then verify the webhook. Required when
   * webhook.routing is 'per-account-url'.
   */
  peekOrderReference?(body: unknown): string | undefined;

  /** NEW, optional: drops personal data we do not need before the raw webhook is stored. */
  sanitizeWebhookPayload?(body: unknown): unknown;
}
```

HTTP client (`src/shared/infrastructure/http/http-client.ts`), additive:
- `safeToRetry?: boolean`: lets a read-only POST (Telr `check`) be retried like a GET. Default false, so nothing changes for existing calls.
- `form?: Record<string, string>`: sends `application/x-www-form-urlencoded`, if ever needed. Raw XML already works through `body` plus a `content-type` header.

### A.2 One adapter per provider

```text
src/modules/gateways/providers/
  kashier/        unchanged files, plus accountRef() and the new capability fields
  telr/
    telr-credentials.ts   storeId, authKey, adviceSecret, remoteKey (optional)
    telr-status.ts        order status code -> ours (table in section E)
    telr-webhook.ts       form parsing, tran_check (SHA1), tran_store check, parse, sanitize
    telr-refund.ts        Remote API XML request and answer parsing
    telr.provider.ts      class TelrPaymentProvider implements PaymentProviderPort
  fake/           unchanged, plus the new capability fields
  provider-contract.ts    NEW shared contract suite (section H), imported by each adapter's spec
```

Each adapter owns its config, HTTP calls, signing, amount format and status mapping. Nothing Telr-specific goes outside `providers/telr/` except one registration line in `gateways.module.ts`.

### A.3 Registry and resolver

- **Registry:** keep `ProviderRegistry` as is (`provider-registry.ts`). Add Telr to the list in `gateways.module.ts:43-56`.
- **Resolver:** keep `GatewaySelector` plus the pure `selectGatewayConnections`. Add two filters:
  1. drop connections whose provider is switched off (kill switch, section B);
  2. drop connections whose provider's `capabilities()` no longer lists the currency (defense in depth: today only the stored `supportedCurrencies` is checked at selection time).
- **Method support:** payments have no "method" field today, so there is nothing to check yet. When a method field is added, the same filter uses `capabilities().methods`.

### A.4 Domain stays provider-agnostic

- `Payment` and `PaymentAttempt` keep provider as a plain string.
- New domain idea: a **pending reason** on the attempt (`ON_HOLD`), our own word, not Telr's.

### A.5 Picture

```mermaid
flowchart LR
  subgraph interface
    PC[PaymentsController]
    WC[ProviderWebhooksController]
    CR[CheckoutReturnController]
    AC[Admin controllers]
  end
  subgraph application
    CP[CreatePaymentUseCase]
    CS[CheckoutStarter]
    SY[PaymentStatusSync]
    WH[HandleProviderWebhookUseCase]
    SEL[GatewaySelector]
    REG[ProviderRegistry]
    PORT{{PaymentProviderPort}}
    REC[ReconciliationJob]
  end
  subgraph domain
    PAY[Payment aggregate]
    RULES[gateway-selection rules]
  end
  subgraph infrastructure
    K[KashierPaymentProvider]
    T[TelrPaymentProvider]
    F[FakePaymentProvider]
    DB[(Postgres)]
  end
  PC --> CP --> SEL --> RULES
  CP --> CS --> REG --> PORT
  CR --> SY --> PORT
  WC --> WH --> SY
  REC --> SY
  SY --> PAY
  K -. implements .-> PORT
  T -. implements .-> PORT
  F -. implements .-> PORT
```

## B. Switching rules

### B.1 Where the switch lives (challenge of the starting idea)

| Rafa's idea | Audit finding | Recommendation |
|---|---|---|
| 1. Global default provider in env | Credentials are per app (`GatewayConnection`), so a global default has nothing to point at without an app connection. Changing env also needs a deploy. | **Drop it.** Replace with a deployment-wide **kill switch in the database** (B.4). |
| 2. Per client app, per currency or country, in the database | Already exists per app and per currency: connection `priority`, `isEnabled`, `isFallback`, `supportedCurrencies`. Changeable at runtime through `PATCH .../gateway-connections/:id`, audit-logged. | **Keep.** Per currency works by limiting `supportedCurrencies`. For "Kashier first for EGP but fallback for USD", add two Kashier connections with different priorities (works today). Country: no country field exists in the API, so skip until needed. |
| 3. Per-request override, admin or test only | Already exists for **every** client key (`provider` on create and retry), as the SPEC asks (`docs/SPEC.md:152`, `:189`). Making it admin or test only would break apps that send it. | **Keep as today.** It never falls back to another provider (`docs/SPEC.md:373`). |

**Priority order (target):**

```mermaid
flowchart TD
  A[New payment: app, mode, currency, optional provider] --> B[Load the app's connections]
  B --> C[Keep enabled connections of the key's mode with a registered adapter]
  C --> D[Drop providers switched off by the kill switch]
  D --> E{Provider named in the request?}
  E -- yes --> F[Keep only that provider. None left: PROVIDER_NOT_AVAILABLE, no fallback]
  E -- no --> G[Keep all]
  F --> H[Keep connections whose supportedCurrencies AND provider capabilities include the currency]
  G --> H
  H --> I[Marketplace payee: keep connections with connected accounts]
  I --> J{Anything left?}
  J -- no --> K[Fail fast: NO_GATEWAY_AVAILABLE]
  J -- yes --> L[Sort by priority, then age. Primary = first. Fallbacks = later ones marked isFallback]
```

### B.2 Never pick a provider that cannot do the payment

- At connection save: `assertSettingsFitProvider` already refuses currencies the adapter does not support (`connection-rules.ts:5-28`).
- At selection: new capability filter (A.3), so a capability change in code can never route a payment to an adapter that refuses it.

### B.3 Switching affects new payments only

Already true, and the plan adds a test to lock it in:
- Status checks use the attempt's own `provider` and `gatewayConnectionId` (`payment-status-sync.ts:33-50`).
- Refunds use the succeeded attempt's provider and connection (`create-refund.use-case.ts:106-125`).
- Webhooks only touch attempts of the connection that verified them (`handle-provider-webhook.use-case.ts:116`).
- A disabled connection still serves old attempts (`findById` ignores `isEnabled`, `payment-status-sync.ts:33`).
- Connections with attempts cannot be deleted (`schema.prisma:228`, `docs/SPEC.md:374`).

**New guard (closes risk 5):** when an admin replaces credentials on a connection that has attempts, compare `provider.accountRef(old)` with `accountRef(new)`. If they differ, refuse with 409 `GATEWAY_ACCOUNT_CHANGE_NOT_ALLOWED` ("create a new connection instead"). Same account with a new key (rotation) stays allowed. This is the only Kashier-side behavior change in the plan, and it is admin-only.

### B.4 Kill switch

- New table `provider_settings` (section C). No row means enabled.
- New admin endpoint `PUT /v1/admin/providers/:provider/status` with `{ "enabled": false, "reason": "Telr outage" }`. Audit-logged.
- **Effect on new payments. Recommendation: fall back to the next eligible connection.**
  - It behaves exactly like disabling a connection today: the next connection by priority becomes primary (`gateway-selection.ts:45-50`, then `:84-89`). That path is already tested (`test/gateway-connections.e2e-spec.ts:194`).
  - Fail fast only when nothing else fits (`NO_GATEWAY_AVAILABLE`), or when the client named that provider (`PROVIDER_NOT_AVAILABLE`).
  - Why not fail fast always: an outage at one gateway would stop payments for apps that have a working second gateway configured.
- **Effect on old payments:** none. Status checks, webhooks, reconciliation and refunds keep working, because money may already have moved.

### B.5 Audit of every switch

- Connection changes are already audit-logged with before and after (`update-gateway-connection.use-case.ts:71-81`), actor from `x-admin-actor`.
- **New:** a `routing.changed` audit entry in the same transaction, in plain words: for each mode and currency of the app, the primary connection before and after (for example `live EGP: kashier (conn A) -> telr (conn B)`). Written by connection create, update and delete, and by the kill switch.
- **New:** `x-admin-actor` is required on the kill switch endpoint, so a deployment-wide change always names a person.
- **New:** `GET /v1/admin/client-apps/:clientAppId/routing?mode=live&currency=EGP` shows what the selector would pick now, and why other connections were left out. Use it before and after a switch.

### B.6 Credentials per app, per payment, per webhook

- **Where they live:** `GatewayConnection`, encrypted, per app and per mode (exists). Two apps can use two Telr stores or two Kashier merchant accounts. They can also share one store, each with its own connection.
- **Per payment:** the attempt stores its connection id. Every later call decrypts that connection's credentials (exists).
- **Per webhook, Kashier:** connection id in the URL (unchanged).
- **Per webhook, Telr:** `POST /v1/webhooks/telr` with no connection id. Steps (detail in D):
  1. take `tran_cartid` without trusting it;
  2. find our attempt (the cartid is the attempt id);
  3. load that attempt's connection and decrypt its credentials;
  4. verify `tran_check`, and check `tran_store` equals the connection's store id.

  This works for shared stores, test and live on one store, and several apps.

### B.7 Adding provider number 3

| Change | Where |
|---|---|
| New adapter folder | `src/modules/gateways/providers/<name>/` |
| One factory and one list entry | `src/modules/gateways/gateways.module.ts` |
| Fixtures and sources | `test/fixtures/<name>/` |
| Fake API for e2e | `test/utils/fake-<name>.ts` |
| Docs and Postman request | `docs/`, `postman/build-collection.mjs` |
| **Core (domain, payments, webhooks, reconciliation, selection)** | **Nothing**, once this plan's port extension is in (webhook profile, ON_HOLD, accountRef, peek). |

The one exception would be a gateway that needs a concept we do not have yet (for example a status beyond ON_HOLD). That change would go into the port once, then serve every gateway.

## C. Data model

### C.1 Proposed Prisma changes (not applied)

```diff
+/// Why a PENDING attempt is still pending, when the gateway says more than "pending".
+enum AttemptPendingReason {
+  /// Authorised but held for manual review at the gateway (Telr status H). Not paid, not failed.
+  ON_HOLD
+}

 model PaymentAttempt {
   ...
   status                AttemptStatus
+  /// Set only while the attempt is PENDING for a known reason. Cleared when it leaves PENDING.
+  pendingReason         AttemptPendingReason?
   ...
   @@index([paymentId])
   @@index([providerSessionId])
+  /// One gateway session (Kashier session id, Telr order ref) belongs to one attempt only.
+  @@unique([provider, providerSessionId])
   @@index([status, createdAt])
   @@map("payment_attempts")
 }

+/// Deployment-wide switch per gateway adapter. No row means enabled.
+model ProviderSetting {
+  /// Adapter name, for example "telr".
+  provider  String   @id
+  isEnabled Boolean  @default(true)
+  /// Why it was switched off. Shown to admins.
+  reason    String?
+  createdAt DateTime @default(now())
+  updatedAt DateTime @updatedAt
+
+  @@map("provider_settings")
+}
```

Constraints Rafa asked about, and why most already exist:

| Wanted | Today | Change |
|---|---|---|
| Unique provider + provider reference | `providerReference` is unique across all providers (`schema.prisma:208`), which is stronger | none |
| Unique provider + webhook event id | `dedupeKey` is unique and starts with the provider name (`schema.prisma:286`, `kashier-webhook.ts:123`). Telr will use `telr:<tran_ref>:<tran_status>` | none |
| Unique provider + gateway session | only an index (`schema.prisma:231`) | add `@@unique([provider, providerSessionId])` |

### C.2 Migration

- One migration, for example `provider_switching`. Rafa types the command (it is worth learning):
  `npx prisma migrate dev --name provider_switching --create-only`, then reviews the SQL, then `npm run db:migrate`.
- Expected SQL (Prisma generates the real one):

```sql
CREATE TYPE "AttemptPendingReason" AS ENUM ('ON_HOLD');
ALTER TABLE "payment_attempts" ADD COLUMN "pendingReason" "AttemptPendingReason";
CREATE UNIQUE INDEX "payment_attempts_provider_providerSessionId_key"
  ON "payment_attempts" ("provider", "providerSessionId");
CREATE TABLE "provider_settings" (
  "provider"  TEXT PRIMARY KEY,
  "isEnabled" BOOLEAN NOT NULL DEFAULT true,
  "reason"    TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
```

- **Pre-check** (must return no rows, or the unique index fails):

```sql
SELECT "provider", "providerSessionId", count(*)
FROM "payment_attempts"
WHERE "providerSessionId" IS NOT NULL
GROUP BY 1, 2 HAVING count(*) > 1;
```

- **Rollback SQL:**

```sql
DROP TABLE "provider_settings";
DROP INDEX "payment_attempts_provider_providerSessionId_key";
ALTER TABLE "payment_attempts" DROP COLUMN "pendingReason";
DROP TYPE "AttemptPendingReason";
```

### C.3 Backfill

- **None needed.** `PaymentAttempt.provider` is NOT NULL and already set on every row (`schema.prisma:206`, written at `checkout-starter.ts:76`, `:93`). Existing rows hold `kashier` or `fake`.
- Check after the migration: `SELECT "provider", count(*) FROM "payment_attempts" GROUP BY 1;`
- `pendingReason` starts NULL everywhere (correct: no Kashier attempt is ever on hold).
- `provider_settings` starts empty (every provider enabled).

## D. Webhooks

### D.1 Routes

| Route | Used by | Connection found by |
|---|---|---|
| `POST /v1/webhooks/:provider/:connectionId` | Kashier (unchanged), any `per-connection-url` provider | the URL |
| `POST /v1/webhooks/:provider` (NEW) | Telr, any `per-account-url` provider | `peekOrderReference(body)` finds the attempt, the attempt gives the connection |

- The new route answers 404 for a provider whose profile is `per-connection-url`, so Kashier cannot be reached without a connection id.
- The admin connection response shows the right `webhookUrl` for each provider: one helper builds it from the profile, used by both `checkout-starter.ts:65` and `admin-gateway-connections.controller.ts:247`.
- Telr's per-order `webhooks` field exists in the create request, but Telr does not document what it posts there. **Not used** until a test-mode run shows its format.

### D.2 Body parsing

- Add `express.urlencoded` **only under `/v1/webhooks`**, with the same `BODY_LIMIT`, keeping the exact bytes on `req.rawBody`.
- Everything else stays JSON only (`docs/SPEC.md:349`).
- Telr does not state its content type. The parser accepts form bodies, and the Telr adapter also accepts JSON, until a real test-mode advice shows which one Telr sends.

### D.3 Steps (target)

```mermaid
sequenceDiagram
  participant T as Telr
  participant C as Webhook controller
  participant H as HandleProviderWebhookUseCase
  participant A as Telr adapter
  participant DB as Postgres
  T->>C: POST /v1/webhooks/telr (form body)
  C->>H: provider, rawBody, parsed body
  H->>A: sanitizeWebhookPayload(body)
  H->>DB: store raw event (RECEIVED)
  H->>A: peekOrderReference(body) = tran_cartid (untrusted)
  H->>DB: find attempt by providerReference, then its connection
  H->>A: verifyWebhook(rawBody, headers, that connection's credentials)
  Note over A: SHA1 tran_check, case-insensitive, constant time. tran_store must equal storeId.
  alt invalid or unknown
    H-->>T: 401 (bad check) or 200 ignored (unknown cartid)
  end
  H->>A: parseWebhook(body), dedupeKey telr:tran_ref:tran_status
  alt duplicate
    H-->>T: 200 (Telr profile; Kashier keeps 409)
  end
  H->>H: PaymentStatusSync.syncAttempt (asks Telr check)
  H->>DB: record paymentTransactionRef on the attempt (tran_ref, verified)
  H-->>T: 200 empty
```

### D.4 "Return 200 fast, then process": a challenge

- Today the handler confirms with the gateway **before** answering (`handle-provider-webhook.use-case.ts:135-150`). In practice that is one status call: 8 s max for Kashier, 5 s planned for Telr.
- Moving to "answer 200, then process in a queue" needs a new inbox table and a worker. It also changes a flow that works and is tested for Kashier.
- **Recommendation: keep the inline flow for both providers.** Reasons:
  - when the check fails we answer 503, Telr retries twice more within 10 s, then reconciliation catches up (section F);
  - one code path for both gateways.
- The inbox can be added later without changing adapters.

### D.5 Rules kept for every provider

- **Store once:** the raw event is stored first. The dedupe key is claimed only after success (unchanged).
- **Amount and currency:** decided only from the gateway's status answer, compared with our record in `Payment.applySuccess` (`payment.ts:371-378`). Telr's `tran_amount` and `tran_currency` from the webhook are logged if they differ, never used to decide.
- **Browser return is never proof:** the return page always asks the gateway (`checkout-return.controller.ts:53`). Telr can add transaction data to the return URL, but that is off by default and unsigned. We ignore it.
- **PII:** the Telr adapter's `sanitizeWebhookPayload` drops the `bill_*` fields before storage, and keeps `card_last4` only.

## E. Telr adapter

### E.1 Facts used (checked in docs.telr.com, 2026-11-17)

| Fact | Status | Source |
|---|---|---|
| Use the classic Hosted Payment Page, `POST https://secure.telr.com/gateway/order.json`, JSON | Verified | `reference/payment-page` |
| Create body: `method:"create"`, `store` (integer), `authkey`, `order { cartid, test, amount, currency, description, trantype? }`, `return { authorised, declined, cancelled }` (all required), optional `framed`, `panels`, `webhooks` (max 2) | Verified | `reference/payment-page` |
| `cartid` unique, max 63; duplicate gives `E56:Duplicate transaction` | Verified | `reference/payment-page`, `reference/authorisation-response-codes` |
| `description` max 63 | Verified | `reference/payment-page` |
| `test`: `"1"` test, `"0"` live (schema default is `"1"`, so always send it) | Verified | `reference/payment-page` |
| `amount`: string in major units (`"9.50"`) | Verified | `reference/payment-page` |
| `customer { ref, email, name { title, forenames, surname }, address {...}, phone }`; name needs forenames and surname | Verified | `reference/customer-details` |
| Response `order.ref`, `order.url`; the ref is "only valid for a short time" (no duration given) | Verified, duration not found | `reference/how-the-hosted-payment-page-works` |
| Errors come with HTTP 200 as `{ error: { message, note } }` | Verified | `reference/payment-page`, `reference/check-status-1` |
| Check: `method:"check"`, `store`, `authkey`, `order { ref }`; answer has `order.cartid`, `order.amount`, `order.currency`, `order.status.code`, `order.status.text` | Verified | `reference/check-status-1` |
| `order.transaction` in the check answer | **Not documented** (only on invoices) | `reference/check-status-1` |
| Order status codes 1, 2, 3, 4, -1, -2, -3, -4 | Verified | `reference/authorisation-response-codes` |
| Separate test host | Not found: test mode is only the `test` flag | |
| Transaction Advice: HTTP POST to a URL set in Merchant Admin (Payment Page or Security, then "Transaction advice"); port 80 or 443 | Verified | `reference/webhook` |
| Advice content type | **Not stated** (PHP sample reads `$_POST`) | `reference/webhook` |
| Advice fields include `tran_store`, `tran_type`, `tran_class`, `tran_test`, `tran_ref`, `tran_prevref`, `tran_firstref`, `tran_currency`, `tran_amount`, `tran_cartid`, `tran_desc`, `tran_status`, `tran_authcode`, `tran_authmessage`, `tran_check`, card, billing and `xtra_` fields | Verified | `reference/webhook` |
| `tran_check` = SHA1 of `secret:tran_store:tran_type:tran_class:tran_test:tran_ref:tran_prevref:tran_firstref:tran_currency:tran_amount:tran_cartid:tran_desc:tran_status:tran_authcode:tran_authmessage`; empty value for a missing field; URL-decoded values; if `tran_order` is enabled it goes between `tran_firstref` and `tran_currency` | Verified | `reference/webhook` |
| Which secret signs `tran_check` | **Not stated** ("the secret key") | `reference/webhook` |
| Case-insensitive compare | Not stated; the PHP sample uses `strcasecmp` and trims values | `reference/webhook` |
| Reply HTTP 200; 3 attempts, 5 s apart | Verified | `reference/webhook` |
| `tran_order` (order ref) not sent by default | Verified | `reference/webhook` |
| Refunds: Remote API, XML, `POST https://secure.telr.com/gateway/remote.xml`, `<remote><store/><key/><tran><type>refund</type><class>ecom</class><currency/><amount/><ref/><test/></tran></remote>` | Verified | `reference/request-methods` |
| Refund `ref` is the original transaction ref; currency must match; only against a sale or capture | Verified | `reference/request-methods`, `reference/transaction-types` |
| Remote API is off by default; its key comes with the Remote setup; needs a static IP | Verified | `reference/get-started`, `reference/request-methods`, `reference/admin-system` |
| Refund answer `auth.status` (`A` = done), `auth.tranref`, `auth.message`; declines may use an `<Error>` shape | Verified | `reference/authorisation-response-1` |
| Partial refund allowed (not above the original); several partials | Partial verified; several partials not stated | `reference/request-methods`, `reference/admin-system` |
| Currencies: AED, BHD, CAD, EGP, EUR, IDR, GBP, JOD, JPY, KHR, KWD, MYR, OMR, PHP, QAR, SAR, SGD, THB, USD, VND, INR (depends on the store's bank accounts) | Verified | `reference/supported-currencies` |

### E.2 Credentials

| Field | Used for | Rule |
|---|---|---|
| `storeId` | `store` in every call, `tran_store` check | digits only, safe integer |
| `authKey` | Hosted Payment Page `authkey` (create, check) | non-empty, max 500 |
| `adviceSecret` | `tran_check` verification | non-empty; which Merchant Admin secret it is must be confirmed (J.5) |
| `remoteKey` | Remote API `key` (refunds) | optional. Without it, a refund fails clearly and no money moves. |

`accountRef(credentials)` returns `storeId`.

### E.3 Create checkout (request mapping)

| Our input | Telr field | Note |
|---|---|---|
| `"create"` | `method` | |
| `storeId` | `store` | as a number |
| `authKey` | `authkey` | |
| attempt id (`orderReference`) | `order.cartid` | 36 characters, unique per attempt. Rafa's note suggested "payment id + attempt number"; the attempt id is already unique per attempt, so no change. |
| mode | `order.test` | `"1"` for test connections, `"0"` for live |
| `amount.toMajorString()` | `order.amount` | `"100.00"`. Confirm the format for JPY (0 decimals) and KWD, BHD, OMR, JOD (3 decimals) in test mode. |
| currency code | `order.currency` | |
| description cut to 63, or a fixed text when empty | `order.description` | |
| `"sale"` | `order.trantype` | Only after the value's spelling is confirmed; until then the store default (must be Sale) is used. |
| return URL x3 | `return.authorised`, `.declined`, `.cancelled` | All three point to `/v1/checkout/return/:attemptId`, which asks Telr anyway. |
| `customer.email`, `customer.reference`, `customer.phone` | `customer.email`, `customer.ref`, `customer.phone` | Name not sent: Telr needs forenames and surname, and we hold one string. |
| `language` | not sent | No JSON key documented (`ivp_lang` is the old form API). |
| `expiresAt` | not sent | No field. Telr decides; `enforcesCheckoutExpiry: false`. |
| `webhookUrl` | not sent | Per-order `webhooks` payload not documented. |
| `0` | `framed` | Full page. |

- **Answer:** `order.ref` becomes `sessionId` (stored as `providerSessionId`); `order.url` becomes `checkoutUrl`.
- **Errors:** an `error` object is non-retryable (for example `E56`). Timeouts and 5xx are retryable, which allows a fallback connection. A Telr order left behind by a timeout is harmless: the next attempt has a new cartid, and the old order is never paid.
- **HTTP:** never retried, timeout 15 s.

### E.4 Status check

- `POST order.json` with `method:"check"`, `order.ref = providerSessionId`.
- `safeToRetry: true`, 1 retry, 5 s timeout (Telr's advice waits on it).
- Refuse an answer whose `order.cartid` is not our order reference (same rule as Kashier, `kashier.provider.ts:166-174`).
- `paidAmount` from `order.amount` plus `order.currency`, only for SUCCEEDED.
- `providerTransactionId` from `order.transaction.ref` **only if** a real test answer shows it. Otherwise it comes from the verified advice (`paymentTransactionRef`).

### E.5 Status mapping

**Order status (from `check`, the only thing that decides):**

| Telr code | Telr text (docs) | Ours | What happens to the payment |
|---|---|---|---|
| 3 | Paid (captured sale, not on hold) | SUCCEEDED | SUCCEEDED, or REQUIRES_REVIEW if amount or currency differ |
| 2 | Authorised (not captured: an AUTH, or a SALE placed on hold) | **ON_HOLD** | stays PENDING with `pendingReason: ON_HOLD`. Never auto-expired. Never treated as paid. |
| 1 | Pending | PENDING | waits |
| 4 | Payment Requested | PENDING | waits |
| -1 | Expired | EXPIRED | EXPIRED if it is the current attempt |
| -2 | Cancelled | CANCELLED | FAILED (customer may retry), as for Kashier (`docs/SPEC.md:378`) |
| -3 | Declined | FAILED | FAILED |
| -4 | Replaced (not explained) | PENDING | Safe default until Telr explains it. Reconciliation expires it after expiry plus grace. |
| missing or other | | PENDING | never decide on an unknown value |

**How we show "on hold":** the payment stays PENDING (not paid, not failed). The attempt gets `pendingReason: ON_HOLD`. `GET /v1/payments/:id` shows `pendingReason`, and the client app gets a new `payment.on_hold` webhook (J.1). When the merchant accepts in Telr Merchant Admin, the next check returns 3 (SUCCEEDED). When they reject, it returns -3 or -2 (FAILED).

**Advice `tran_status` (only triggers a check, never decides):**

| `tran_status` | Meaning (docs) | `outcome` |
|---|---|---|
| A | Authorised | SUCCESS |
| H | Authorised, on hold, manual inspection | PENDING |
| anything else (for example D, E, C, X) | "could not be processed" | FAILURE |

**Advice `tran_type`** (compared case-insensitively):
- Sale, Auth, Capture, Void, Capture Reversal: kind `payment`;
- Refund, Refund Reversal: kind `refund`, stored and ignored, as for Kashier;
- anything else: `other`.

### E.6 Webhook verification

1. Read fields from the raw body (`URLSearchParams`, which decodes `%xx` and `+`). Fall back to JSON if the content type is JSON. Trim values.
2. Build the string: `adviceSecret`, then the 14 fields in the documented order, joined with `:`. Insert `tran_order` after `tran_firstref` only when the field is present. Use an empty string for a missing field.
3. SHA1, hex, lower case. Compare with `tran_check` lower-cased, in constant time.
4. `tran_store` must equal the connection's `storeId`.
5. Dedupe key `telr:<tran_ref>:<tran_status>`. `paymentTransactionRef = tran_ref` only for kind `payment` and status A or H.

### E.7 Refunds (Remote API)

| Telr answer | Ours |
|---|---|
| `auth.status` A | SUCCEEDED, `providerRefundId = auth.tranref` |
| a documented decline (for example D, C) or the `<Error>` shape with a decline code | FAILED (Telr refused, no money moved) |
| E with code 99 "Unknown error", or any status we do not know | PENDING for an admin |
| timeout, network error, 5xx | throw retryable: PENDING for an admin (same rule as Kashier) |
| no `remoteKey`, or no transaction ref on the attempt | throw non-retryable: FAILED with a clear message, no call made |

- **XML:** use a maintained parser (`fast-xml-parser`, entity processing off) rather than regular expressions. This is a new dependency; Rafa approves it at step 9.
- **Never retried.**
- **Capabilities:** `refunds: true`, `partialRefunds: true`. A second partial refund that Telr refuses comes back as FAILED, so no money is at risk.

### E.8 Capabilities

```ts
{
  refunds: true,
  partialRefunds: true,
  connectedAccounts: false,
  currencies: ['AED', 'BHD', 'CAD', 'EGP', 'EUR', 'IDR', 'GBP', 'JOD', 'JPY', 'KHR', 'KWD',
               'MYR', 'OMR', 'PHP', 'QAR', 'SAR', 'SGD', 'THB', 'USD', 'VND', 'INR'],
  methods: ['card'],
  credentialFields: ['storeId', 'authKey', 'adviceSecret', 'remoteKey'],
  enforcesCheckoutExpiry: false,
  webhook: { routing: 'per-account-url', duplicateStatus: 200, bodyFormats: ['form', 'json'] },
}
```

Each connection's `supportedCurrencies` must be set to what that store's bank accounts really allow.

## F. Reconciliation job

The job exists (`reconciliation.job.ts`) and is provider-agnostic. Three changes:

1. **Held attempts are never expired.**
   - An attempt with `pendingReason: ON_HOLD` is still re-checked at every recheck interval, but skips the "expire after expiry plus grace" step (`reconciliation.job.ts:83-92`).
   - After `RECONCILE_HOLD_ALERT_HOURS` (new, default 24), it logs a warning and appears in the admin search (filter `pendingReason`).
2. **Late sweep** for providers with `enforcesCheckoutExpiry: false` (Telr).
   - Attempts we marked EXPIRED with `CHECKOUT_EXPIRED` keep being checked for `RECONCILE_LATE_WINDOW_HOURS` (new, default 24), every `RECONCILE_LATE_RECHECK_MINUTES` (new, default 60).
   - Only a success is applied (a late success is already allowed: `payment-status.ts:30`). A final attempt never changes otherwise (`payment.ts:404`).
3. **Failed webhook first:** when a verified webhook's check fails, reset that attempt's `lastCheckedAt` so the next run picks it up early.

**Why Telr needs it:**
- Telr tries the advice only 3 times, 5 s apart. A short outage on our side loses it.
- The advice may be set to "authorised only", so declines never arrive.
- Many customers never come back to the return URL.
- Telr closes orders on its own timing, not ours.
- A held payment can be accepted at Telr hours later.

Without reconciliation, a paid Telr order could stay PENDING forever.

## G. Kashier refactor

All Kashier code already lives in `src/modules/gateways/providers/kashier/` (section 4). What moves or changes, with **zero payment behavior change**:

| Change | From | To |
|---|---|---|
| Duplicate webhook status (409) | hardcoded in `provider-webhooks.controller.ts:62-68` | Kashier's `capabilities().webhook.duplicateStatus = 409` |
| Webhook URL format | duplicated in `checkout-starter.ts:65` and `admin-gateway-connections.controller.ts:247` | one helper using the profile; Kashier keeps `/v1/webhooks/kashier/:connectionId` |
| New port members | none | Kashier: `accountRef = merchantId`, `enforcesCheckoutExpiry: true`, `webhook: { per-connection-url, 409, ['json'] }` |
| Swagger enums and examples | `payment.dto.ts:131`, `:153`, `gateway-connection.dto.ts:27` | no hardcoded enum; text says "see GET /v1/admin/providers" |
| Redaction lists | Kashier names only | add `authkey`, `authKey`, `adviceSecret`, `remoteKey`, `key` (provider responses) |

**Before any of this,** step 1 adds safety-net tests (section H.1). They must pass before and after each step.

**The only intended Kashier-side difference** is the admin guard in B.3: changing a connection to another merchant account is refused once it has payments.

## H. Testing

### H.1 Safety net for Kashier (step 1, before any change)

1. **E2E full flow with the real Kashier adapter** (fake Kashier API): create, checkout return, SUCCEEDED, `payment.succeeded` in the outbox.
2. **Golden requests:** the fake Kashier API records every request. The test pins the exact method, path, headers (names only) and body of create, status and refund.
3. **Switch keeps old payments:** an app pays payment A on Kashier, then is switched (the fake gateway gets priority 0, or Kashier is disabled). Payment B goes to the fake gateway. For payment A:
   - a signed Kashier webhook is still processed;
   - reconciliation still asks Kashier;
   - a refund still goes to Kashier with the Kashier order id;
   - the fake gateway receives no call for A.
4. Keep `test/webhooks.e2e-spec.ts:99` (409 on duplicate) and `:77` (empty 200) as they are.

### H.2 Shared contract suite

`src/modules/gateways/providers/provider-contract.ts` exports `describeProviderContract(name, makeAdapter, fixtures)`. Every adapter's spec calls it. It checks:
- capabilities: ISO currencies, `partialRefunds` only with `refunds`, a credential field list, a webhook profile;
- credentials: missing or unknown fields are refused, and the message never contains the values;
- create: never retried on 5xx or timeout; 5xx, 429 and timeout are retryable; a refusal is not;
- status: unknown provider statuses give PENDING; SUCCEEDED carries `paidAmount`; an answer for another order reference is refused;
- refund: a clear refusal gives FAILED; timeout and 5xx throw retryable; never retried;
- webhook: valid passes; changed body, wrong secret and missing signature fail; the dedupe key starts with `<name>:`;
- secrets: no credential value appears in any error message.

### H.3 Adapter unit tests with recorded fixtures

- `test/fixtures/telr/` holds the docs' own examples (create, check, error, advice, Remote API answers), with a `SOURCES.md` naming each page.
- Real test-mode answers are added once captured (with ids anonymised).
- `telr.provider.spec.ts` checks every field of section E.3, every status in E.5, and the "error with HTTP 200" cases.

### H.4 Webhook signature tests (Telr)

- valid advice;
- tampered amount, status or cartid;
- **wrong store** (`tran_store` differs from the connection's store);
- wrong secret;
- missing optional fields (empty-string rule);
- upper-case `tran_check`;
- percent-encoded and `+` values;
- `tran_order` present and absent;
- JSON body variant.

### H.5 E2E

- `test/utils/fake-telr.ts`: a fake `order.json` (create, check) and `remote.xml`, plus a `signedTelrAdvice()` helper.
- `test/telr.e2e-spec.ts`:
  - create;
  - return page;
  - advice to the connection-less route;
  - duplicate gets 200;
  - unknown cartid is acknowledged;
  - wrong store gets 401;
  - check down gives 503 then reconciliation;
  - on hold, then accepted;
  - on hold never expires;
  - late success after expiry;
  - refund.
- `test/telr-live.e2e-spec.ts`: runs only when `TELR_TEST_STORE_ID`, `TELR_TEST_AUTH_KEY` (and optional `TELR_TEST_ADVICE_SECRET`) are in `.env`. It creates one test order (`test: "1"`) and reads it back as pending. Never pays.
- **Manual test mode run** (`docs/TESTING.md`), with ngrok for the advice:
  - `4000 0000 0000 0002`, CVV `123`: approved;
  - CVV `041`: insufficient funds;
  - CVV `321`: declined;
  - CVV `999`: on hold, then accept or reject in Merchant Admin;
  - `4111 1111 1111 1111`: 3D Secure page;
  - expiry date: January of next year (`reference/admin-system`).

## I. Rollout steps

Every step ends with the code compiling and all tests green. Rafa commits after each step; rollback means reverting that commit.

**Standard check** (used below):

```bash
npm run typecheck && npm run lint && npm test && npm run test:e2e
```

E2E needs Docker Postgres (`docker compose up -d`). `npm run gate` runs this plus the app, Newman and the dash check.

### 1. Safety-net tests for Kashier
- **Goal:** lock today's Kashier behavior and the "switch keeps old payments" rule.
- **Files:** `test/kashier-flow.e2e-spec.ts` (new), `test/provider-switch.e2e-spec.ts` (new), `test/utils/fake-kashier.ts` (records requests).
- **Verify:** standard check. The new tests pass on today's code, unchanged.
- **Roll back:** delete the new test files.

### 2. Extend the port; Kashier becomes a fully clean adapter (no behavior change)
- **Goal:** sections A.1 and G. Webhook profile, ON_HOLD in the type, `accountRef`, optional `peekOrderReference` and `sanitizeWebhookPayload`, HTTP `safeToRetry`, shared contract suite, redaction lists, Swagger cleanup.
- **Files:**
  - `payment-provider.port.ts`, `kashier.provider.ts`, `fake-payment.provider.ts`;
  - `provider-webhooks.controller.ts`, a new `gateways/application/webhook-url.ts`, `checkout-starter.ts`, `admin-gateway-connections.controller.ts`;
  - `http-client.ts`, `pino-options.ts`, `redact-provider-response.ts`;
  - `payment.dto.ts`, `gateway-connection.dto.ts`;
  - `providers/provider-contract.ts` (new) and the adapter specs.
- **Verify:** standard check, then `npm run docs:export`. `git diff docs/openapi.json` shows only text and enum changes.
- **Roll back:** revert the commit.

### 3. Data model
- **Goal:** section C. `pendingReason`, unique `(provider, providerSessionId)`, `provider_settings`.
- **Files:** `prisma/schema.prisma`, `prisma/migrations/<timestamp>_provider_switching/migration.sql`, `payment-attempt.ts` and the Prisma payment repository mapping.
- **Verify:**
  1. Run the pre-check SQL (C.2).
  2. Rafa types `npx prisma migrate dev --name provider_switching --create-only`, reads the SQL, then `npm run db:migrate`.
  3. Run `npx prisma migrate status`, then the standard check.
- **Roll back:** run the rollback SQL (C.2), delete the migration folder, revert.

### 4. Resolver with the kill switch and capability check (Kashier only)
- **Goal:** sections A.3, B.2 and B.3: selection drops switched-off providers and capability misfits; the credential account guard.
- **Files:**
  - `gateway-selection.ts` and its spec;
  - `gateway-selector.ts`;
  - a new `provider-settings.repository.ts` (port plus Prisma implementation);
  - `update-gateway-connection.use-case.ts`.
- **Verify:** standard check. New unit tests: kill switch falls back; a requested provider that is switched off fails fast; account change refused; key rotation on the same account allowed.
- **Roll back:** revert. Empty `provider_settings` means nothing is switched off.

### 5. Telr create and check
- **Goal:** sections E.1 to E.5 and E.8. Telr is registered. Nothing routes to it until an admin adds a Telr connection.
- **Files:**
  - `providers/telr/telr-credentials.ts`, `telr-status.ts`, `telr.provider.ts` and their specs;
  - `gateways.module.ts`;
  - `test/fixtures/telr/*`, `test/utils/fake-telr.ts`;
  - Postman "Add Telr test connection".
- **Verify:** standard check (contract suite passes for Telr), `npm run docs:export`, then `npm run start:dev` and `npm run test:postman`. Manual: create a test connection, create a payment with `provider: "telr"`, open `checkoutUrl`.
- **Roll back:** disable Telr with the kill switch row, or revert.

### 6. Telr webhook
- **Goal:** section D and E.6. Form parser on `/v1/webhooks`, the `POST /v1/webhooks/:provider` route, `tran_check`, store check, 200 on duplicate, `paymentTransactionRef` recorded.
- **Files:**
  - `configure-app.ts`;
  - `provider-webhooks.controller.ts`, `handle-provider-webhook.use-case.ts`;
  - `providers/telr/telr-webhook.ts` and its spec;
  - `payment-status-sync.ts` (records the verified ref);
  - `test/telr.e2e-spec.ts`;
  - Postman "04 Webhook simulator: Telr" (SHA1 with CryptoJS).
- **Verify:** standard check, Postman simulator (valid 200, duplicate 200, tampered 401), `npm run docs:export`. Manual: set the Transaction Advice URL in Telr Merchant Admin (through ngrok), pay a test order, see SUCCEEDED.
- **Roll back:** revert. The Kashier route is untouched.

### 7. On hold and reconciliation
- **Goal:** section F, and ON_HOLD in the domain: `pendingReason`, `payment.on_hold` event, held attempts never expire, late sweep, failed webhook first.
- **Files:**
  - `payment.ts`, `payment-attempt.ts`, `payment-events.ts`;
  - `payment-status-sync.ts` (`toOutcome`);
  - `reconciliation.job.ts`, `prisma-reconciliation.repository.ts`;
  - `env.validation.ts`, `app-config.ts`, `.env.example` (3 new settings);
  - `payment.dto.ts`, `payment.mapper.ts` (`pendingReason`);
  - specs and `test/telr.e2e-spec.ts`.
- **Verify:** standard check. Kashier tests unchanged (Kashier never reports ON_HOLD). Manual: CVV `999`, see PENDING with `pendingReason: ON_HOLD`, accept in Merchant Admin, see SUCCEEDED after the next reconciliation run.
- **Roll back:** revert. The column stays nullable and unused.

### 8. Switching config and admin endpoints
- **Goal:** sections B.4 and B.5. `PUT /v1/admin/providers/:provider/status` (actor required), `GET /v1/admin/client-apps/:id/routing`, `routing.changed` audit entries.
- **Files:**
  - `admin-gateway-connections.controller.ts` (or a new `admin-providers.controller.ts`);
  - new use cases for the kill switch and the routing preview;
  - the create, update and delete connection use cases (audit);
  - DTOs, Swagger, Postman requests with test scripts.
- **Verify:** standard check, the docs guard (`test/docs.e2e-spec.ts`), `npm run docs:export`, `npm run test:postman`.
- **Roll back:** revert. Remove any `provider_settings` rows.

### 9. Telr refunds
- **Goal:** section E.7, after Telr enables the Remote API and the outbound IP is fixed.
- **Files:** `providers/telr/telr-refund.ts` and its spec, `telr.provider.ts`, `package.json` (`fast-xml-parser`, with Rafa's approval), fixtures, fake `remote.xml`, e2e.
- **Verify:** standard check. Manual: a test-mode refund, then a partial refund, then a second partial refund (to learn Telr's rule).
- **Roll back:** revert. Telr refunds then fail clearly; refund in Merchant Admin and record it through the admin resolve endpoint.

### 10. Docs and runbook
- **Goal:** `docs/learning/phase-NN-telr.md` (every field with its source), `docs/SPEC.md` (Telr section, decisions, open questions), `docs/ADD_A_GATEWAY.md` (webhook profile, peek, accountRef), `docs/TESTING.md` (Telr manual run), and a runbook `docs/payments/switching-runbook.md`. The runbook covers:
  - preview the routing;
  - change priority or enable a connection;
  - check the audit entry;
  - the kill switch;
  - what happens to old payments;
  - how to undo.
- **Verify:** `npm run gate` (includes the no-dash check).
- **Roll back:** revert.

## J. Open questions

1. **How should "on hold" look to client apps?**
   - **Recommended:** the payment stays PENDING, with `pendingReason: "ON_HOLD"` in `GET /v1/payments/:id` and a new `payment.on_hold` webhook. This is additive: apps that ignore it keep working.
   - Alternative: a new top-level status ON_HOLD. That changes the state machine and every app's status handling.
2. **Kill switch: fall back or fail fast?**
   - **Recommended:** fall back to the next eligible connection, exactly like disabling a connection today. Fail fast only when nothing else fits, or when the client named that provider.
3. **Where the switch lives: OK to drop the env default?**
   - **Recommended:** no env default. Routing stays per app in the database (priority, enabled, currencies), plus the new database kill switch. The per-request `provider` field stays open to every client key, as the SPEC defines it today.
4. **Webhooks: keep "confirm with the gateway, then answer"?**
   - **Recommended:** yes, for both gateways. A failed check answers 503, so Telr retries twice, and reconciliation (plus the late sweep) is the safety net.
   - "Answer 200 now, process from a queue" can come later if Telr's timing proves too tight.
5. **Telr account facts I need from you.** Please check in Telr Merchant Admin or with Telr support:
   - (a) which secret signs `tran_check` (the Transaction Advice secret key?);
   - (b) whether the Remote API is enabled, its key, and our static outbound IP;
   - (c) whether staging and production can have **separate stores** (one advice URL per store);
   - (d) that the store's default transaction type is Sale.

   **Recommended:** a separate test store for staging. Build refunds (step 9) only after (b) is done.

---

## Appendix: Telr pages read (2026-11-17)

All under `https://docs.telr.com/reference/` (append `.md` for Markdown):
- `payment-page`
- `check-status-1`
- `how-the-hosted-payment-page-works`
- `customer-details`
- `iframe-display`
- `transaction-detail-on-return-url`
- `webhook`
- `authorisation-response-codes`
- `test-cards`
- `admin-system`
- `get-started`
- `request-methods`
- `transaction-types`
- `authorisation-response-1`
- `post_gateway-remote-json`
- `supported-currencies`
- `additional-languages`
- `getorder` (newer Payments API, not used)

Page index: `https://docs.telr.com/llms.txt`.

**Still to confirm with a real test-mode run** (none of these block steps 1 to 4):
1. the advice content type;
2. whether `check` returns `order.transaction`;
3. the meaning of order status -4;
4. the accepted `trantype` value;
5. the amount format for 0-decimal and 3-decimal currencies;
6. how long `order.ref` stays valid;
7. what Telr posts to the per-order `webhooks` URLs.

---

## Implementation notes (2026-11-18)

Built as planned, with these simplifications (less code, same safety):

1. **Kill switch in selection:** no new filter. The selector passes "registered and not switched off" as the known providers, so the existing rules already fall back, or fail fast for a named provider.
2. **Capability filter at selection (A.3, item 2):** not added. Saving a connection already refuses currencies the adapter does not support.
3. **`routing.changed` audit entries (B.5):** not added. Connection changes and the kill switch are audit-logged with before and after, and the routing preview shows the effect.
4. **Routing preview:** shows the connections in order, or the error. It does not explain each connection that was left out.
5. **Unknown cart in a Telr advice:** answered 404, like an unknown connection, instead of 200. Telr retries twice, then stops.
6. **Reconciliation:** the late sweep uses constants (24 hours, every 60 minutes) instead of env settings; no hold alert after N hours; no "failed webhook first" (Telr retries, and the next run catches up).
7. **Telr create:** no `customer` object. It is not in the create schema the docs list.
8. **Telr refunds:** the XML answer is read with a small tag reader; no `fast-xml-parser` dependency.
9. **HttpClient:** `safeToRetry` only; no `form` option (not needed).
10. **Contract suite:** `src/modules/gateways/providers/payment-provider.contract.ts`, excluded from the build by name (`*.contract.ts`).
11. **Migration:** generated with `prisma migrate diff`, because `prisma migrate dev` needs an interactive terminal. The SQL is the one in C.2.
