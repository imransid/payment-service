# Universal Payment Service: Specification

Source: Rafa's project brief (2026-10-28), with the decisions from section 14 applied.
Working rules for building this service live in [CLAUDE.md](../CLAUDE.md).

## 1. How we work

See [CLAUDE.md](../CLAUDE.md). That file is the single source of truth for the working rules.

## 2. What we are building

A standalone, reusable **payment service**. Any of Rafa's applications (Go Style, Pick&Go, Yalla Night, future apps) can plug into it to take payments, without knowing which payment gateway is used underneath.

Goals:

- **Provider-agnostic.** Kashier is the first gateway. Later we will add others (for example Stripe, Paymob, Tap, Checkout.com). Adding a new gateway must mean adding one new adapter folder, with no changes to the domain or to client apps.
- **Switchable at runtime.** Each client app can have several gateway connections. We can change which gateway an app uses (or set a priority and fallback order) from config in the database, without redeploying.
- **Multi-tenant.** One deployment serves many client apps. Each app has its own API keys, its own gateway credentials (test and live), its own webhook URL, and can only see its own data.
- **Secure by default.** We never touch raw card data (hosted checkout and payment sessions only), secrets are encrypted at rest, every inbound and outbound webhook is signed and verified.

Out of scope for v1: payouts, subscriptions or recurring billing, POS terminals, saved cards. Design so they can be added later, but do not build them now.

## 3. Tech stack

- NestJS 12 (ES modules), TypeScript 6.0 strict mode, Node 24 LTS
- Prisma 7.10.1 with PostgreSQL 18
- class-validator and class-transformer for input validation (global ValidationPipe with `whitelist: true`, `forbidNonWhitelisted: true`)
- `@nestjs/config` with schema validation of env vars at boot (fail fast if a required var is missing)
- pino logger (nestjs-pino) with redaction of secrets
- `@nestjs/throttler` for rate limiting, helmet for headers
- `@nestjs/schedule` for background jobs in v1 (outbox relay, reconciliation). Design jobs so they could move to BullMQ later.
- Native `fetch` (Node 24) for provider HTTP calls, wrapped in one small HTTP client with timeout and retry
- Vitest for unit and e2e tests, oxlint for linting
- Docker + Docker Compose for local and deployment, port from env (default 8086)
- OpenAPI docs via `@nestjs/swagger` (full requirements in section 9.1)
- Postman collection and environments kept in the repo, plus Newman to run them from the terminal and CI (full requirements in section 9.2)

## 4. Architecture: Domain-Driven Design with ports and adapters

Use a clean layered structure per module:

- **domain**: entities, aggregates, value objects, domain events, repository interfaces (ports), domain errors. Pure TypeScript. No NestJS, no Prisma, no HTTP imports here.
- **application**: use cases (one class per use case, for example `CreatePaymentUseCase`), DTOs, application ports such as `PaymentProviderPort`.
- **infrastructure**: Prisma repositories, provider adapters (Kashier), crypto, HTTP client, jobs.
- **interface** (presentation): controllers, guards, request and response DTOs, mappers.

Dependency rule: interface -> application -> domain. Infrastructure implements the ports defined in domain and application. The domain never depends on anything outside itself.

Folder layout:

```text
src/
  main.ts
  app.module.ts
  config/                     env schema and typed config
  shared/
    domain/                   Money, Currency, Result, base Entity, DomainError
    infrastructure/           prisma, crypto (encryption, hmac), http-client, logger
    interface/                guards, filters, interceptors (idempotency), correlation id middleware, swagger
  modules/
    health/                   health endpoint (interface layer only)
    client-apps/              tenants, API keys, webhook endpoints of client apps
    gateways/                 gateway connections per client app, provider registry
      providers/
        kashier/              Kashier adapter (only Kashier-specific code lives here)
    payments/                 Payment aggregate, attempts, refunds, use cases
    provider-webhooks/        inbound webhooks from gateways
    notifications/            outbound signed webhooks to client apps (outbox + delivery)
    reconciliation/           job that re-checks pending payments with the gateway
    audit/                    audit log
prisma/
  schema.prisma
test/
```

## 5. Domain model

### Value objects
- `Money`: amount stored as integer **minor units** (for example 10000 = 100.00 EGP) plus `Currency`. Never use floats for money. Adapters convert to the provider format (Kashier expects a string like "100.00").
- `Currency`: ISO 4217 code, validated.
- `ProviderName`: enum-like value ("kashier" for now).
- `PaymentMode`: "test" or "live".

### Payment aggregate (root)
Fields: id (UUID), clientAppId, externalOrderId (the client app's own order id), amount (Money), status, description, customer (email, reference, optional name and phone), metadata (JSON), returnUrl, createdAt, updatedAt, version (for optimistic locking).

Status state machine (enforce transitions inside the aggregate, throw a domain error on illegal ones):

```text
CREATED -> PENDING -> SUCCEEDED -> PARTIALLY_REFUNDED -> REFUNDED
                   -> FAILED
                   -> EXPIRED
                   -> CANCELLED
                   -> REQUIRES_REVIEW
CREATED -> CANCELLED
SUCCEEDED -> REFUNDED
PARTIALLY_REFUNDED -> PARTIALLY_REFUNDED
FAILED -> PENDING                       (new attempt)
EXPIRED -> PENDING                      (new attempt)
FAILED -> SUCCEEDED                     (late success on an old attempt)
EXPIRED -> SUCCEEDED                    (late success on an old attempt)
FAILED -> REQUIRES_REVIEW               (late success, amount or currency mismatch)
EXPIRED -> REQUIRES_REVIEW              (late success, amount or currency mismatch)
CANCELLED -> REQUIRES_REVIEW            (success after cancel)
SUCCEEDED -> REQUIRES_REVIEW            (double charge)
PARTIALLY_REFUNDED -> REQUIRES_REVIEW   (double charge)
REFUNDED -> REQUIRES_REVIEW             (double charge)
REQUIRES_REVIEW -> SUCCEEDED            (admin action only)
REQUIRES_REVIEW -> CANCELLED            (admin action only)
REQUIRES_REVIEW -> REFUNDED             (admin action only)
```

Rules for the transitions above:

- **Cancel:** a CREATED or PENDING payment can be cancelled.
- **Success after cancel:** if a gateway reports success for a CANCELLED payment, move it to REQUIRES_REVIEW. Never ignore it, because the customer may have been charged.
- **Amount or currency mismatch:** if a gateway reports success but the paid amount or currency does not match the Payment, move it to REQUIRES_REVIEW and raise an alert. It never auto-succeeds. This applies to every success, including late ones.
- **Late success:** if a gateway reports success for an old attempt of a FAILED or EXPIRED payment, no other attempt of that payment has already succeeded, and the amount and currency match: set SUCCEEDED and send `PaymentSucceeded`.
- **Double charge:** if a gateway reports success for an attempt while another attempt of the same payment has already succeeded, move the payment to REQUIRES_REVIEW.
- **Leaving review:** an admin resolves a REQUIRES_REVIEW payment to SUCCEEDED, CANCELLED or REFUNDED. Each resolution needs a reason note, is audit logged, and sends the event for the new status to the client app. Nothing else can move a payment out of review. In v1, resolving to REFUNDED only records a refund already done outside the service (for example in the Kashier dashboard): the admin must enter the gateway refund reference, and no gateway call is made.
- **Partial refunds:** PARTIALLY_REFUNDED -> PARTIALLY_REFUNDED is allowed while total refunded stays below the paid amount. When total refunded equals the paid amount, the payment goes to REFUNDED.
- **Retry:** a FAILED or EXPIRED payment can get a new attempt (customer retries) and go back to PENDING.

### PaymentAttempt (entity inside Payment)
One attempt per checkout session at a gateway. Fields: id, paymentId, gatewayConnectionId, provider, providerReference (the order reference we send to the gateway, must be unique per attempt), providerSessionId, checkoutUrl, status, rawLastResponse (redacted), expiresAt.

Why attempts exist: Kashier rejects a reused order reference (error `ERR_ORD_02`), and switching gateway mid-payment needs a fresh session. So the Payment keeps one stable id for the client app, while each try at a gateway is a separate attempt with its own unique reference.

### Refund (entity inside Payment)
id, paymentId, amount, reason, status (PENDING, SUCCEEDED, FAILED), providerRefundId. Total refunded can never exceed the captured amount.

### Domain events
`PaymentCreated`, `PaymentSucceeded`, `PaymentFailed`, `PaymentExpired`, `PaymentCancelled`, `PaymentRequiresReview`, `PaymentRefunded`, `RefundFailed`. These are written to an outbox table in the same DB transaction as the state change, then delivered to the client app by the notifications module.

## 6. The provider port (the heart of "switchable gateways")

Define in the application layer:

```ts
interface PaymentProviderPort {
  readonly name: ProviderName;
  capabilities(): ProviderCapabilities;            // refunds, partial refunds, currencies, methods
  createCheckout(input: CreateCheckoutInput, creds: DecryptedCredentials): Promise<CheckoutResult>;
  getPaymentStatus(input: StatusInput, creds: DecryptedCredentials): Promise<ProviderPaymentStatus>;
  refund(input: RefundInput, creds: DecryptedCredentials): Promise<ProviderRefundResult>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string>, creds: DecryptedCredentials): boolean;
  parseWebhook(body: unknown): NormalizedProviderEvent;
  accountRef(creds: DecryptedCredentials): string;          // merchant account, not secret
  peekOrderReference?(body: unknown): string | undefined;   // per-account webhook URLs
  sanitizeWebhookPayload?(body: unknown): unknown;          // drop personal data before storage
}
```

Capabilities also declare `enforcesCheckoutExpiry` and a webhook profile (`routing`: per connection or per merchant account, `duplicateStatus`: 200 or 409, `bodyFormats`). Normalized statuses include `ON_HOLD` (authorised, held for review at the gateway). Every adapter passes the shared contract suite (`src/modules/gateways/providers/payment-provider.contract.ts`).

- A `ProviderRegistry` maps `ProviderName` to its adapter. Adding a gateway = write an adapter + register it. Nothing else changes.
- A `GatewaySelector` picks the connection for a payment: if the client request names a provider, use that connection (if enabled for that app); otherwise use the app's highest-priority enabled connection that supports the currency. If session creation fails with a retryable error and another connection is configured as fallback, try the next one and record both attempts.
- All provider statuses are mapped into our own normalized status. Provider-specific values never leak into the domain.

## 7. Kashier adapter details (v1 provider)

Use the Payment Sessions flow (hosted checkout). Facts from the Kashier docs:

- Base URLs: test `https://test-api.kashier.io`, live `https://api.kashier.io`. The mode comes from the gateway connection, never hardcoded.
- Auth headers on every call: `Authorization: <secret key>` (raw value, NOT "Bearer ...") and `api-key: <payment API key>`.
- Create session: `POST /v3/payment/sessions`. Required fields: `expireAt` (future ISO 8601), `maxFailureAttempts`, `amount` (string, for example "100.00"), `currency` (EGP, USD, GBP, EUR), `order` (unique per merchant, use the attempt's providerReference), `merchantId` (MID-...), `merchantRedirect`, `type` ("one-time"), `display` ("en" or "ar"), `customer` (at least `email` and `reference`). Optional: `paymentType` ("credit"), `allowedMethods` (for example "card,wallet"), `serverWebhook` (per-payment webhook URL). Response contains `sessionUrl` (and the session id).
- Get session: `GET /v3/payment/sessions/{sessionId}/payment`. Use this to confirm the real result. Never trust the browser redirect alone.
- Webhooks: JSON body `{ event, data }`. `event` is one of pay, authorize, capture, refund, partial_refund, void, reject, reversal. IMPORTANT: Kashier also sends webhooks for failed operations with the same `event`, so branch only on `data.status` (SUCCESS, FAILURE, PENDING), never on `event` alone.
- Webhook signature: take `data.signatureKeys`, sort alphabetically, pick those keys from `data`, URL-encode only the values (strict encoding, same as the `query-string` npm package: spaces become `%20`, `|` becomes `%7C`), join as `key=value&key=value`, HMAC-SHA256 with the **Payment API Key** (not the secret key), hex digest, compare to header `x-kashier-signature` using a timing-safe comparison.
- Known test vector for a unit test (from Kashier docs): key `11111`, payload `amount=1&channel=online%20%7C%20e-commerce&currency=EGP&kashierOrderId=9ad06b17-755b-4e21-9774-aff3e2726ac9&merchantOrderId=1653481557813&method=card&orderReference=TEST-ORD-38855&status=SUCCESS&transactionId=TX-249893963&transactionResponseCode=00` must produce `9610477b2255b2a8ef84fd89adfaa5f1305ff9c20324205851890f1ea03109f4`.
- Webhook responses: return 200 quickly with no body. Return 409 for an event already processed. Anything else (or slower than 30 seconds) makes Kashier retry, up to 10 times with backoff.
- Test card: `5123450000000008`, expiry `06/25`, CVV `100` gives APPROVED. In test mode the expiry date selects the outcome, so other expiry dates give declines on purpose (useful for failure tests). Note: `06/25` is in the past as of 2026-10-28. Verify on the real run in Phase 6 that it still gives APPROVED.
- Refunds: check the Kashier docs for the exact refund endpoint before implementing. If not sure, stop and ask Rafa.

## 7a. Telr adapter details (second provider)

Classic Hosted Payment Page. Every field and its source: `docs/learning/phase-13-telr.md`.

- One host, `https://secure.telr.com`; test mode is `order.test = "1"`.
- Create and check: `POST /gateway/order.json` (`method` "create" or "check", `store`, `authkey`). Errors come with HTTP 200 as `{ error: { message, note } }`.
- Order status: 3 paid, 2 authorised but held (ON_HOLD), 1 and 4 pending, -1 expired, -2 cancelled, -3 declined, -4 and unknown codes pending.
- Transaction Advice: one URL per store (`POST /v1/webhooks/telr`), form or JSON body, `tran_check` = SHA1 of the advice secret and 14 fields; `tran_store` must be the connection's store; duplicates answered 200.
- Refunds: Remote API, XML, against the transaction ref recorded from the verified advice. Needs the optional `remoteKey` credential (Telr enables the Remote API on request; it needs a fixed outbound IP).
- No expiry field: reconciliation's late sweep asks again for 24 hours after we expire a checkout.

Switching gateways: `docs/payments/switching-runbook.md`.

## 8. Security requirements

1. **Client app authentication**: each client app gets API keys. Show the full key once at creation, store only a SHA-256 hash plus a short public prefix for lookup. Keys can be rotated and revoked, and two keys can be active during rotation. Header: `x-api-key`. Compare with timing-safe equality.
2. **Tenant isolation**: every query is scoped by `clientAppId` taken from the authenticated key, never from the request body. Write a test that proves app A cannot read app B's payment.
3. **Secrets at rest**: gateway credentials (secret key, API key, merchant id) are encrypted with AES-256-GCM using a master key from env (`ENCRYPTION_KEY`, 32 bytes base64). Store iv, auth tag and ciphertext. Design a `KeyProvider` interface so we can move to a cloud KMS later. Credentials are decrypted only inside the adapter call and never logged or returned by any API.
4. **Idempotency**: `POST /payments` and `POST /payments/:id/refunds` require an `Idempotency-Key` header. Store key + clientAppId + request hash + response. Same key and same body returns the stored response; same key with a different body returns 422.
5. **Uniqueness**: unique constraint on (clientAppId, externalOrderId) so one order cannot create two payments.
6. **Inbound webhooks**: store the raw event first (deduplicated by provider + transactionId + status), verify the signature, then process. After a valid webhook, also call `getPaymentStatus` before marking SUCCEEDED, as a second check. Invalid signatures are logged (without secrets) and rejected.
7. **Outbound webhooks to client apps**: each client app has a webhook URL and its own signing secret. Sign the raw body with HMAC-SHA256 and send headers `x-payment-signature`, `x-payment-timestamp`, `x-payment-event-id`. Include the timestamp in the signed string to block replay attacks. Retries with exponential backoff, delivery records kept, manual resend endpoint.
8. **Amount integrity**: when a gateway reports success, compare the paid amount and currency with the Payment. A mismatch moves the payment to REQUIRES_REVIEW and raises an alert. It never auto-succeeds.
9. **Concurrency**: optimistic locking (version column) or `SELECT ... FOR UPDATE` inside a transaction when changing payment status, so a webhook and the reconciliation job cannot both apply the same transition.
10. **Return URL safety**: each client app has an allowlist of return URL origins. The service rejects any `returnUrl` outside the allowlist (prevents open redirects).
11. **General**: helmet, rate limiting per API key, request body size limit, no stack traces in production responses, pino redaction for `authorization`, `api-key`, `x-api-key`, credentials and card-like numbers, CORS disabled (server-to-server only), correlation id on every request and log line.
12. **Admin endpoints** (managing client apps and gateway connections) are protected by a separate admin key from env, and every admin action writes an audit log entry (who, what, when, before and after, with secrets masked).

## 9. API (v1)

Client app endpoints (auth: `x-api-key`):

- `POST /v1/payments`: create payment and checkout. Body: externalOrderId, amount (minor units), currency, customer, description, metadata, returnUrl, optional provider, optional language. Returns paymentId, status, checkoutUrl, expiresAt.
- `GET /v1/payments/:id`: get payment with attempts and refunds (no secrets, no raw provider payload).
- `GET /v1/payments?externalOrderId=...`: lookup by the client's own order id.
- `POST /v1/payments/:id/retry`: new attempt for a FAILED or EXPIRED payment, optional provider switch.
- `POST /v1/payments/:id/cancel`: cancel a CREATED or PENDING payment.
- `POST /v1/payments/:id/refunds`: full or partial refund.

Public endpoints (no API key):

- `POST /v1/webhooks/:provider/:connectionId`: inbound gateway webhooks. The connectionId tells us which credentials to verify with.
- `GET /v1/checkout/return/:attemptId`: the gateway's `merchantRedirect` points here. We check the real status with the gateway, then redirect the customer to the client app's `returnUrl` with `?paymentId=...&status=...`. The client app must still confirm status via API or webhook.

Admin endpoints (auth: admin key):

- CRUD client apps, rotate API keys, set webhook URL and rotate its signing secret, set allowed return URL origins.
- CRUD gateway connections per client app: provider, mode (test or live), encrypted credentials, enabled flag, priority, fallback flag, supported currencies.
- List outbound webhook deliveries and resend one.
- Resolve a payment in REQUIRES_REVIEW to SUCCEEDED, CANCELLED or REFUNDED, with a required reason note (audit logged). Resolving to REFUNDED also requires the gateway refund reference and makes no gateway call in v1.

All responses use one consistent error shape: `{ error: { code, message, details? }, correlationId }`.

## 9.1 API documentation: Swagger (OpenAPI)

Swagger is the main way Rafa will read and try the API. It must be complete and accurate, not a half-filled page.

Setup:

1. Put all Swagger setup in one file, `src/shared/interface/swagger/setup-swagger.ts`, called from `main.ts`. Do not scatter setup code across the project.
2. Enable the `@nestjs/swagger` CLI plugin in `nest-cli.json` (with `classValidatorShim: true` and `introspectComments: true`). This reads types and class-validator rules from DTOs automatically, so we write fewer decorators by hand.
3. Use `DocumentBuilder` with: title "Payment Service API", a description that explains the payment flow in 5 short steps, version from `package.json`, and a server list from env (local, staging).
4. Serve the UI at `/docs` and the raw spec at `/docs-json` (and `/docs-yaml`). The JSON URL is what Postman imports.
5. UI options: `persistAuthorization: true` (keys stay after page refresh), `displayRequestDuration: true`, `filter: true`, `tryItOutEnabled: true`, `docExpansion: 'none'`, sorted tags.

Security schemes (so the "Authorize" button works for every kind of caller):

- `api-key`: header `x-api-key`, for client app endpoints.
- `admin-key`: header `x-admin-key`, for admin endpoints.
- Webhook and return endpoints show no security, because Kashier and browsers call them.
- Every endpoint is marked with the right scheme using `@ApiSecurity`, so locked endpoints show a lock icon.

Documenting endpoints (every single endpoint, no exceptions):

- `@ApiTags` per module, in a sensible order: Payments, Refunds, Checkout, Provider Webhooks, Admin: Client Apps, Admin: Gateway Connections, Admin: Webhook Deliveries, Health.
- `@ApiOperation` with a short `summary`, a plain-English `description`, and a stable `operationId` (for example `createPayment`). Stable ids matter because Postman folders and any generated client use them.
- `@ApiHeader` for `Idempotency-Key` on the endpoints that require it, marked required, with a UUID example.
- Every request DTO property has an `example`, a `description`, and its enum values. Amount fields clearly say "minor units, 10000 = 100.00 EGP".
- Every response is a real response DTO class (never `any`), documented with `@ApiOkResponse` or `@ApiCreatedResponse`.
- One shared `ErrorResponseDto` matching our error shape, used on every endpoint for 400, 401, 403, 404, 409, 422 and 429 as relevant. A small composed decorator `@ApiStandardErrors()` makes this one line per endpoint.
- Use named examples (`@ApiBody` with `examples`) for the important requests, for example "Create EGP payment with Kashier" and "Partial refund".
- Never put real keys, real card numbers or real customer data in examples. Only placeholders and Kashier's public test values.

Safety:

- Controlled by env: `SWAGGER_ENABLED` (true or false) and optional `SWAGGER_USER` and `SWAGGER_PASSWORD`. When the user and password are set, `/docs` and `/docs-json` are behind HTTP basic auth. Default: enabled in local, enabled with basic auth in staging, disabled in production.
- An e2e test loads `/docs-json` and checks that every route has an `operationId`, a tag and at least one documented response. This stops undocumented endpoints from slipping in.
- An npm script `docs:export` writes the spec to `docs/openapi.json`, so the spec is versioned in git and changes are visible in pull requests.

## 9.2 Testing with Postman

Everything must be testable from Postman as well as from Swagger. Files kept in the repo:

```text
postman/
  payment-service.postman_collection.json
  local.postman_environment.json
  staging.postman_environment.json
  README.md
```

Environments (variables only, values for secrets left empty in git):

- `baseUrl`, `adminKey`, `apiKey`, `clientAppId`, `gatewayConnectionId`, `paymentId`, `attemptId`, `refundId`, `kashierPaymentApiKey` (only used by the webhook simulator), `idempotencyKey`.
- Secrets are marked as type "secret" in Postman. The environment files are committed with empty secret values, and the README explains how to fill them in locally.

Collection structure (folders follow the Swagger tags):

1. **00 Setup (admin)**: create client app (test script saves `clientAppId` and `apiKey` into the environment), add allowed return origin, add Kashier test gateway connection (saves `gatewayConnectionId`), set client webhook URL.
2. **01 Happy path**: create payment (saves `paymentId` and opens the way to the `checkoutUrl`), get payment, lookup by externalOrderId. The README says: open `checkoutUrl` in the browser, pay with the Kashier test card, then run "get payment" and see SUCCEEDED.
3. **02 Failure and retry**: create payment, (pay with a failing test expiry), retry with a new attempt, cancel.
4. **03 Refunds**: full refund, partial refund, refund more than paid (expects an error).
5. **04 Webhook simulator**: sends a fake Kashier webhook to our own endpoint. Its pre-request script builds the signature exactly like Kashier (sort `signatureKeys`, strict URL-encode values, HMAC-SHA256 with `kashierPaymentApiKey` using CryptoJS) and sets `x-kashier-signature`. Includes one request with a valid signature, one with a broken signature (expects rejection), and one duplicate (expects 409). This allows webhook testing without ngrok.
6. **05 Security checks**: no API key (401), wrong API key (401), app A reading app B's payment (404), missing Idempotency-Key (400), same Idempotency-Key with a different body (422).
7. **Health**.

Scripts:

- Collection-level pre-request script: generates a fresh UUID into `idempotencyKey` for every request unless a request sets its own. A request that tests idempotency reuses the previous key on purpose.
- Every request has test scripts: check the status code, check the important fields exist, and save ids into the environment for the next request. Running the whole collection in order must work with zero manual copy and paste (except paying in the browser).
- Auth is set once at the collection or folder level (header `x-api-key` from `{{apiKey}}`, admin folder uses `x-admin-key` from `{{adminKey}}`), not repeated per request.

Keeping Postman and Swagger in sync:

- The Postman collection is hand-maintained (because of the scripts and flow order), but every request matches an `operationId` from Swagger. The matching `operationId` is noted in each request's description.
- Alternative: importing `{{baseUrl}}/docs-json` into Postman auto-generates requests. Useful for quick exploring; the curated collection is for real testing.
- npm scripts:
  - `test:postman`: runs the collection with Newman against the local environment.
  - `test:postman:ci`: same, with a JUnit reporter for CI.
- The README in `postman/` explains in 5 short steps: import the collection, import an environment, fill the secrets, run "00 Setup", run the other folders.

## 10. Prisma schema (models to design)

ClientApp, ApiKey, ClientWebhookEndpoint, AllowedReturnOrigin, GatewayConnection (with encrypted credentials columns), Payment, PaymentAttempt, Refund, ProviderWebhookEvent (raw inbound, unique dedupe key), OutboxEvent, WebhookDelivery, IdempotencyRecord, AuditLog.

Use UUID ids, `createdAt`/`updatedAt` on every table, BigInt or Int for minor-unit amounts, Prisma enums for statuses, and indexes on every column used for lookup (clientAppId, externalOrderId, providerReference, providerSessionId, status + createdAt for the reconciliation job).

## 11. Background jobs

- **Outbox relay**: picks unsent OutboxEvents, sends signed webhooks to client apps, records each delivery, retries with backoff, gives up after N tries and marks as failed (visible in admin).
- **Reconciliation**: every few minutes, finds attempts that are PENDING and older than X minutes, asks the gateway for the real status, and applies it. Attempts past `expiresAt` with no success become EXPIRED.
- **Cleanup**: deletes old idempotency records and old raw webhook events after a retention period from config.

## 12. Build phases (stop after each one and wait for Rafa's ok)

Rule for every phase from Phase 3 on: any new endpoint is fully documented in Swagger (section 9.1) and gets its Postman requests with test scripts (section 9.2) in the same phase. A phase is not done until its endpoints can be tested from both Swagger and Postman.

1. **Project setup**: Nest project, strict TS, config with env validation, pino logger with redaction, health endpoint, Docker Compose with Postgres, Swagger setup file with both security schemes and basic auth option, Postman folder with the collection skeleton, both environments and the Newman scripts. Verify: `/health` returns ok, `/docs` opens and shows Health, `/docs-json` loads, and `npm run test:postman` passes the health request.
2. **Prisma schema + shared kernel**: all models, first migration, Money and Currency value objects with unit tests. Includes a short explanation of what is different in Prisma 7 compared to older versions.
3. **Client apps + API key auth + admin key**: create app, issue key, guard, tenant scoping, audit log.
4. **Gateway connections**: encryption service with tests, connection CRUD, ProviderRegistry, GatewaySelector.
5. **Payment domain**: aggregate, state machine, attempts, domain events, repository. Unit tests for every allowed and forbidden transition.
6. **Kashier adapter: create checkout + get status**. Contract tests with mocked HTTP. Then a real run against Kashier test mode with the test card.
7. **Create payment use case + idempotency + return URL endpoint**. Verify end to end: create payment, pay with test card, land on the return URL.
8. **Inbound webhooks**: raw event store, signature check (with the known test vector), dedupe, 200/409 behavior, double check via get status. Test first with the Postman webhook simulator, then for real through ngrok.
9. **Outbox + outbound signed webhooks to client apps**, delivery records, resend.
10. **Refunds** (after confirming the Kashier refund endpoint with Rafa).
11. **Reconciliation and cleanup jobs**.
12. **Hardening**: rate limits, swagger off in prod, security review checklist, e2e test suite, a README that explains how a new client app integrates in 5 steps, and a short "how to add a new gateway" guide.

## 13. Definition of done for v1

- A new app can be registered, given a Kashier test connection, and take a test payment end to end with no code changes.
- Switching that app to another gateway connection is a database or admin API change only.
- Payment status is only ever set to SUCCEEDED after a verified webhook or a direct status check with the gateway, and the amount matches.
- No secret appears in logs, API responses or error messages.
- Domain layer has no imports from NestJS, Prisma or any provider.
- Unit tests cover the state machine, Money, encryption, Kashier signature, and tenant isolation.
- Every endpoint is in Swagger with an operationId, tag, security scheme, examples and documented errors, and the docs e2e test passes.
- The Postman collection runs end to end with Newman against local (except the browser payment step), including the webhook simulator and security checks.

## 14. Decision log

| Date | Decision | Why |
|------|----------|-----|
| 2026-10-28 | TypeScript 6.0, not 7 | Nest CLI 12, the `@nestjs/swagger` plugin and ts-jest do not support TypeScript 7 yet. |
| 2026-10-28 | Node 24 LTS | Supported until April 2028. The Nest 12 CLI code generator needs Node 22.22.3+ or 24.15+. |
| 2026-10-28 | Vitest instead of Jest | Nest 12 starter is ES modules and ships Vitest. Jest's ES module support is still experimental. |
| 2026-10-28 | Prisma 7.10.1 (stable) | npm's `latest` tag points to 8.0.0-rc.28, a release candidate. |
| 2026-10-28 | Docker Postgres on host port 5434 (was 5433) | A local Homebrew Postgres uses 5432, and another project's container (`bpos-postgres`) uses 5433. Changing our port touches nothing outside this project. |
| 2026-10-28 | Correlation id set in middleware | Interceptors run after guards, so a 401 from a guard would have no correlation id. |
| 2026-10-28 | PENDING -> CANCELLED allowed | Section 9 cancel endpoint accepts CREATED or PENDING payments. |
| 2026-10-28 | New status REQUIRES_REVIEW (a status, not a flag) | Used for amount or currency mismatch and for success after cancel. Leaves review only by an admin action. |
| 2026-10-28 | PARTIALLY_REFUNDED -> PARTIALLY_REFUNDED allowed | While total refunded is below the paid amount. At equal, go to REFUNDED. |
| 2026-10-28 | Admin resolves REQUIRES_REVIEW to SUCCEEDED, CANCELLED or REFUNDED | Each resolution needs a reason note and is audit logged. |
| 2026-10-28 | Late success on an old attempt of a FAILED or EXPIRED payment sets SUCCEEDED | Only if no other attempt already succeeded and amount and currency match. Sends `PaymentSucceeded`. |
| 2026-10-28 | Success on a second attempt (double charge) sets REQUIRES_REVIEW | The customer may have paid twice, so a human must decide. |
| 2026-10-28 | `PaymentCancelled` and `PaymentRequiresReview` are domain events sent to client apps | Client apps need to know when a payment is cancelled or stuck in review. |
| 2026-10-28 | Late success with an amount or currency mismatch goes to REQUIRES_REVIEW | Same amount integrity rule as every other success (section 8.8). |
| 2026-10-28 | Double charge applies when the payment is SUCCEEDED, PARTIALLY_REFUNDED or REFUNDED | In all three, another attempt has already succeeded. |
| 2026-10-28 | Resolving a review sends the event for the new status (`PaymentSucceeded`, `PaymentCancelled` or `PaymentRefunded`) | The client app must learn the final outcome the same way as for any other status change. |
| 2026-10-28 | Stack traces never appear in any response, not even locally | They go to the log with the correlation id. One rule is safer than an env-dependent one. |
| 2026-10-28 | The API accepts JSON bodies only, up to `BODY_LIMIT` (default 100kb) | Server-to-server JSON API. No form or text parsers means less attack surface. |
| 2026-10-28 | Swagger tags show in the order of section 9.1, not alphabetically | Section 9.1 lists a deliberate order; alphabetical sorting would undo it. |
| 2026-10-28 | E2E tests load the Swagger plugin output through `PluginMetadataGenerator` | Vitest does not run the Nest compiler, so without it tests would see thinner docs than production. |
| 2026-10-28 | Provider names are strings in the database, not an enum | Adding a gateway must not need a migration. Names are checked against the ProviderRegistry instead. |
| 2026-10-28 | Payments, attempts, refunds and outbox events get their ids from the application | The domain needs the id before saving (outbox rows, gateway order reference). |
| 2026-10-28 | Amounts are `number` (safe integer) in the domain and `BigInt` in the database | Safe integers reach 9 quadrillion minor units. The repository converts and checks. |
| 2026-10-28 | Domain errors are thrown `DomainError`s with a code; no `Result` type | Simpler control flow. One table (`domain-error-status.ts`) maps codes to HTTP statuses. |
| 2026-10-28 | `GET /health/ready` checks the database; `GET /health` does not | Liveness must not fail because the database blinked, readiness must. |
| 2026-10-28 | Webhook dedupe key is set only after the signature is verified | Otherwise a forged event with a real transaction id could block the real one with a 409. |
| 2026-10-28 | Attempts store the gateway's own order id (`providerOrderId`) | The Kashier docs show refunds are made against Kashier's order id. |
| 2026-10-28 | The Postman collection is generated from `postman/build-collection.mjs` | Still hand-curated, but written as readable JavaScript instead of hand-edited JSON. |
| 2026-10-28 | `npm run gate` runs the full quality gate | Same checks every phase, and Rafa can rerun them. |
| 2026-10-28 | The e2e setup never resets the test database; it creates it if missing and runs `prisma migrate deploy` | Prisma refuses `migrate reset` from AI agents unless the user consents at that moment, and the permission system rightly blocked Claude from asserting that consent. Tests use unique data, so no reset is needed. People can still wipe it with `npm run db:test:reset`. (Changes Rafa's brief, which asked for a reset before each e2e run.) |
| 2026-10-28 | API keys have a mode (test or live), visible in the key (`psk_test_...`) | Same model as Stripe: a test key only ever uses test gateway connections, so a test key can never charge a real card. |
| 2026-10-28 | At most 2 usable keys per mode per client app | Enough for rotation (old and new side by side), and keys do not pile up. |
| 2026-10-28 | Rotation = new key now, old key keeps working for `graceHours` (default 24, max 168) | Zero-downtime switch for the client app, as spec 8.1 asks. |
| 2026-10-28 | Client apps with payments cannot be deleted, only disabled | Payments are financial records. Disabling stops all keys at once. |
| 2026-10-28 | Optional `x-admin-actor` header names the person in the audit log | There is one shared admin key, so the audit log needs another way to say who acted. |
| 2026-10-28 | Return origins: bare origin only, https, http only for localhost | Exact origin matching blocks open redirects, including look-alike hosts. |
| 2026-10-28 | Extra Swagger tags: Client App, Admin: Payments, Admin: Audit Log, Testing: Fake Gateway | Needed for "who am I", review resolution, the audit log and local testing. Tags without endpoints are hidden. |
| 2026-10-28 | `GET /v1/client-app` ("who am I") for client apps | Lets a client app check its key and settings; also gives the security checks a client endpoint before payments exist. |
| 2026-10-28 | Admin changes and their audit entries share one transaction (`UnitOfWork`) | An action is never saved without its audit entry, and vice versa. |
| 2026-10-28 | Gateway credentials are encrypted as one JSON object with AES-256-GCM, aad `gateway-connection:<id>` | A ciphertext copied to another row fails to decrypt, so credentials cannot be swapped between connections. |
| 2026-10-28 | Gateway connection priority: lower number is tried first | Spec says "highest-priority"; numbering 1 = first is the common convention. |
| 2026-10-28 | Fallback only on retryable gateway errors, and a requested provider never falls back to another provider | Bad credentials fail every retry; an explicit provider choice must be respected. |
| 2026-10-28 | Connections with payments cannot be deleted, only disabled | Attempts reference them. |
| 2026-10-28 | A fake gateway (`provider: "fake"`) exists when `FAKE_PROVIDER_ENABLED=true` (default in local, refused in production) | Lets e2e tests and the Postman collection run end to end without real money or keys. |
| 2026-10-28 | `PUBLIC_BASE_URL` setting (https required in production) | Gateways send customers back to it and post webhooks to it. |
| 2026-10-28 | Lint fails on warnings (`--deny-warnings`) | "Lint clean" must mean no warnings either. |
| 2026-10-28 | A gateway-cancelled (or voided) attempt makes a PENDING payment FAILED, not CANCELLED | CANCELLED is the client app's decision; the customer can still retry after a gateway-side cancel. |
| 2026-10-28 | Only the current attempt (latest with a session) decides FAILED or EXPIRED | An old attempt ending must not undo a newer retry. Success from any attempt is always applied (late success or double charge). |
| 2026-10-28 | A success with no reported amount goes to REQUIRES_REVIEW | Amount integrity cannot be checked, so it never auto-succeeds (spec 8.8). |
| 2026-10-28 | Refunds are reserved (PENDING) before the gateway call; reserved amounts count toward the limit | Two refunds at the same time can never exceed the paid amount. |
| 2026-10-28 | Marketplace payee: optional `payee { reference, providerAccountRef? }` on payments; connections have `supportsConnectedAccounts`; Kashier gets `connectedAccount.merchantId` | Rafa's decision for Go Style. A payment with providerAccountRef on a connection without the flag is rejected (`CONNECTED_ACCOUNTS_NOT_SUPPORTED`). |
| 2026-10-28 | Kashier `connectedAccount` is sent as an object `{ merchantId }` (the Connected accounts guide), not a string (the OpenAPI type) | The docs disagree; the guide and Rafa's brief both use the object. |
| 2026-10-28 | Kashier session statuses map as documented in docs/learning/phase-06-kashier.md; unknown statuses count as PENDING | Never succeed or fail on a value we do not know; reconciliation asks again. |
| 2026-10-28 | Kashier `serverWebhook` is only sent when the webhook URL is https | Kashier cannot reach localhost; configured webhooks must be public https per the docs. |
| 2026-10-28 | `maxFailureAttempts: 3` on every Kashier session | Required field; lets the customer retry a declined card on the same page. |
| 2026-10-28 | The Kashier test card expiry `06/25` approves, per the Kashier testing page | Answers the open question from Phase 1; Rafa confirms it in the manual browser test. |
| 2026-10-28 | The attempt id is the order reference sent to the gateway | Unique per attempt by construction, as gateways require. |
| 2026-10-28 | When no gateway can create a checkout, the payment is still saved (CREATED) and the API answers 502 PROVIDER_UNAVAILABLE with its paymentId | The client can retry later without creating a duplicate order. |
| 2026-10-28 | Retry also works from CREATED (no checkout ever started) | Follows from the previous decision. The state machine already allows CREATED -> PENDING. |
| 2026-10-28 | Idempotency stores successful responses and 502 PROVIDER_UNAVAILABLE; other errors release the key | Stored only when something happened; the client can fix bad input and retry with the same key. Request hash = SHA-256 of method, path and canonical JSON body. |
| 2026-10-28 | Keys are unique per client app across endpoints | Same as Stripe: one key, one request. |
| 2026-10-28 | API keys only see payments of their own mode (test or live) | Test integrations can never read or change live payments. |
| 2026-10-28 | Checkout return answers 303 to the stored returnUrl with paymentId and status, even if the gateway check fails | The customer always gets back to the client app; webhooks and reconciliation catch up. |
| 2026-10-28 | Interactive transactions: maxWait 10 s, timeout 30 s | Prisma's defaults (2 s, 5 s) produced errors under load. |
| 2026-10-28 | Postman folders 02 and 03 always use the fake gateway | They need a decline or a payment on demand; the real Kashier decline is a manual test in docs/TESTING.md. |
| 2026-10-28 | Webhook dedupe key (`provider:transactionId:status`) is claimed only when the event was verified and handled | A forged event cannot block the real one, and a delivery that failed halfway is processed again when the gateway retries. |
| 2026-10-28 | When the second check (gateway status API) fails, the webhook gets 503 and the event is FAILED | Not acknowledged, so the gateway retries; reconciliation also catches up. |
| 2026-10-28 | Webhooks for an unknown order, or for an attempt of another connection, are acknowledged (200) and ignored | Nothing to do, and the gateway should stop retrying. A connection's key can only affect its own attempts. |
| 2026-10-28 | Refund webhooks are stored and acknowledged but do not change refunds | Refund results come from the refund API answer (Phase 10). |
| 2026-10-28 | Kashier signing of non-string values: numbers and booleans as String(value), objects as JSON | Not documented for decimals or nested values; the documented example (integer amount) matches. |
| 2026-10-28 | In v1, resolving a review to REFUNDED only records a refund already done outside (for example in the Kashier dashboard) | The admin enters the gateway refund reference and a reason. No gateway call from this action. An admin-triggered gateway refund can be added in Phase 10 as a separate action. |
| 2026-10-28 | Outbound webhook body `{ id, type, createdAt, data }`; signature `v1=` + hex HMAC-SHA256 of `${timestamp}.${body}`; headers `x-payment-signature`, `x-payment-timestamp`, `x-payment-event-id`; receivers reject timestamps older than 5 minutes | Spec 8.7. The `v1=` prefix lets the scheme change later without breaking receivers. The event id is stable across retries so receivers can ignore duplicates. |
| 2026-10-28 | Webhook signing secret `whsec_` + 32 random bytes, stored encrypted (aad `client-webhook-endpoint:<clientAppId>`), shown only on create and rotate; rotation replaces it at once (no overlap window) | Same rule as API keys. An overlap window can be added later if client apps need zero-downtime rotation. |
| 2026-10-28 | Webhook URLs must be https without credentials; http only for localhost and only when APP_ENV=local | Payment data never travels in clear text; localhost http allows local testing. Private-network hosts are not blocked because only admins set URLs (noted in the security review). |
| 2026-10-28 | Outbox relay claims due events with `FOR UPDATE SKIP LOCKED` and a lease (`nextAttemptAt` = now + batchSize x timeout + 60 s) | Several app instances can run the relay without sending an event twice; a crash mid-send only delays the event until the lease ends. |
| 2026-10-28 | Retries: 30 s doubling up to 1 hour; `OUTBOX_MAX_ATTEMPTS` default 12 (about 5.5 hours), then FAILED | Covers short client outages automatically; longer ones are resent by an admin. |
| 2026-10-28 | Only 2xx is success; redirects are not followed and count as failures | A moved URL cannot silently send payment events to another host. |
| 2026-10-28 | Events are sent one by one per run and may arrive out of order (retries) | Simple and gentle on client apps; receivers use `data.status` or GET the payment. |
| 2026-10-28 | No webhook URL, or a paused one: event marked SKIPPED (not retried); admin resend works once a URL is set and enabled | Events do not pile up for apps that never set a URL. |
| 2026-10-28 | Manual resend: any status, sends now, audit logged; success marks DELIVERED, failure leaves the status and is recorded; answers 200 with `delivery.succeeded` | The admin action itself succeeded even if the client app did not. Automatic updates only touch PENDING rows, so a late automatic failure cannot undo a resend. |
| 2026-10-28 | Background jobs use `@nestjs/schedule`'s SchedulerRegistry through a shared `JobScheduler` (no overlap, `JOBS_ENABLED` switch, waits for running jobs on shutdown) | Interval comes from config at runtime; jobs stay plain classes with `runOnce()` so they can move to BullMQ later. |
| 2026-10-28 | Prisma disconnects in `onApplicationShutdown`; shutdown hooks are enabled in `configureApp` | Running jobs finish before the database closes, also on SIGTERM. (Phase 12 correction: an extra call in `main.ts` added in Phase 9 was a duplicate and was removed.) |
| 2026-10-28 | Test webhook receiver (`/v1/testing/webhook-receiver`) behind the same `FAKE_PROVIDER_ENABLED` switch as the fake gateway | One switch for all local testing aids; production refuses it. |
| 2026-10-28 | Kashier refunds use `PUT /v3/payment/refund/{orderId}` on the api host with the Kashier order id, Authorization only, body `{ apiOperation: "REFUND", reason?, transaction: { amount } }` (amount a number in major units, always sent); `targetTransactionId` not sent | Found in the docs (OpenAPI `refundOrder` and the refunds guide). OpenAPI requires `transaction`, the guide allows the amount for any refund, so sending it is valid under both. `targetTransactionId` is missing from the OpenAPI schema. |
| 2026-10-28 | A refund is reserved as PENDING before the gateway call; 201 is returned with `status` SUCCEEDED, FAILED or PENDING | Concurrent refunds can never exceed the amount; the refund resource exists in every case, its status says what happened. |
| 2026-10-28 | Gateway timeout or 5xx on a refund: the refund stays PENDING (amount reserved) and an admin settles it; Kashier 4xx means FAILED | After no answer the money may have moved. Treating it as FAILED could lead to refunding twice. A 4xx means Kashier refused, so nothing moved. |
| 2026-10-28 | Unknown Kashier refund status words count as PENDING; `REFUNDED` and `PARTIALLY_REFUNDED` in `response.status` count as SUCCEEDED | Never settle on a word we do not know. The OpenAPI text says `response.status` can hold the order state. |
| 2026-10-28 | Only `status`, `response.status` and `transactionId` of a refund answer are kept | The full answer has masked card data and bank details that are not needed. |
| 2026-10-28 | Admin settles a pending refund (`POST /v1/admin/payments/:id/refunds/:refundId/resolve`): note required; SUCCEEDED needs a gateway refund id unless the gateway gave one; FAILED frees the amount | No documented Kashier endpoint to read a refund's status, so a human checks the dashboard. |
| 2026-10-28 | Refund amount optional: without it, everything still refundable is refunded; a partial refund is any refund smaller than the payment amount | Simple for client apps; matches gateways that only allow full refunds. |
| 2026-10-28 | Admin search `GET /v1/admin/payments` (client app, status, mode, order id, `hasPendingRefund`) and `GET /v1/admin/payments/:id` with gateway references | Admins need the gateway ids to look payments up in the gateway dashboard; client apps never see them. |
| 2026-10-28 | Fake gateway credential switch `refunds`: `decline`, `pending`, `unavailable` | Every refund outcome can be tested without real money. |
| 2026-10-28 | Reconciliation: every 120 s, PENDING attempts older than 10 min, each re-checked at most every 10 min, batch 50; claimed with `FOR UPDATE SKIP LOCKED`, stamping `lastCheckedAt` | Catches missed webhooks quickly without hammering the gateway; safe with several instances. All values in config. |
| 2026-10-28 | Reconciliation applies gateway news through `PaymentStatusSync` (same rules as webhooks and the return page) | One place for amount checks, late success, double charge and review. |
| 2026-10-28 | An attempt still PENDING at the gateway 5 minutes after its checkout expired becomes EXPIRED (`CHECKOUT_EXPIRED`); nothing is expired while the gateway cannot be asked | Grace covers a payment finished right at expiry; expiring blind could hide a real payment (a late success would still be applied). |
| 2026-10-28 | Cleanup every 60 min: idempotency records after 24 h, raw gateway webhooks after 90 days, DELIVERED and SKIPPED outbound webhooks after 30 days; FAILED webhooks, payments, refunds and the audit log are never deleted | Keeps growing tables small; keeps what admins and audits need. A reused idempotency key after 24 h is a new request (same as Stripe). |
| 2026-10-28 | Cleanup is its own module reading other modules' tables directly | Housekeeping across modules; keeping it in one place is clearer than spreading delete methods over every module. |
| 2026-10-28 | Rate limiting: fixed one-minute windows, 300 requests per API key (the admin key counted the same way) and 300 per IP for requests without a key; 429 `TOO_MANY_REQUESTS` with `retry-after`; `x-ratelimit-limit` and `x-ratelimit-remaining` on every answer; nothing exempt (health included) | Spec 8.11 asks per API key; per IP covers public routes (webhooks, checkout return). Fixed windows are simple and good enough here. Health probes are far below the limit. |
| 2026-10-28 | Rate limit store in memory behind a `RateLimitStore` port | One instance today; a Redis store replaces it when scaling out (noted in SECURITY_REVIEW). |
| 2026-10-28 | Keys are counted by SHA-256 hash, before authentication | The limiter never holds a key itself; made-up keys get their own bucket, but guessing a real key is infeasible (256 random bits) and the auth guard rejects them right after. |
| 2026-10-28 | `TRUST_PROXY_HOPS` setting (default 0) sets Express `trust proxy` | Behind a load balancer, per-IP limits and logs must use the client IP, not the balancer's. |
| 2026-10-28 | 429 and 500 are documented on every endpoint by `@ApiStandardErrors`, checked by the docs guard | Every request is rate limited and any request can fail. |

| 2026-11-18 | Provider port extended additively (`ON_HOLD`, webhook profile, `enforcesCheckoutExpiry`, `accountRef`, optional `peekOrderReference` and `sanitizeWebhookPayload`) | Telr differs from Kashier in exactly these points; the core never names a gateway. |
| 2026-11-18 | "On hold" is PENDING with `pendingReason: ON_HOLD` and a `payment.on_hold` webhook, not a new payment status | Additive for client apps; the state machine is unchanged. |
| 2026-11-18 | Kill switch per provider in the database (`provider_settings`), falls back to the next connection; no env default provider | Credentials live per app; a DB switch works without a deploy; an outage at one gateway should not stop apps that have a second one. |
| 2026-11-18 | Credentials of another merchant account are refused on a connection with payments (409 `GATEWAY_ACCOUNT_CHANGE_NOT_ALLOWED`) | Old payments are checked and refunded with the connection's credentials and must stay on their account. |
| 2026-11-18 | Webhooks keep "confirm with the gateway, then answer" for every gateway | One code path; a failed check answers 503 so the gateway retries, and reconciliation catches up. |
| 2026-11-18 | Late sweep: attempts we expired are asked again hourly for 24 hours, only for gateways with `enforcesCheckoutExpiry: false` | Telr orders stay payable after our expiry; Kashier closes the session itself. |
| 2026-11-18 | Telr XML refund answers read with a small tag reader, no XML library | Flat, documented answers; no new dependency. |
| 2026-11-18 | An advice for an unknown cart is answered 404 (Telr retries twice, then stops) | Same path as an unknown connection; no credentials to verify it with. |

## 15. Open questions

| Question | Needed by |
|----------|-----------|
| Does the Kashier test card with expiry `06/25` still give APPROVED? The docs say yes; confirm in the manual browser test. | Manual test |
| Kashier: commission or fee split for connected-account (marketplace) payments. Not documented; not built in v1. | Ask Kashier |
| Kashier: who refunds a connected-account payment, and where that money settles. Not documented. | Ask Kashier |
| Kashier: is `connectedAccount` an object `{ merchantId }` (guide) or a string (OpenAPI) on POST /v3/payment/sessions? | Ask Kashier |
| Kashier: a published example of the get-session-payment response for PAID (amount format, orderId). Only PENDING is documented. | Ask Kashier |
| ~~Exact Kashier refund endpoint and fields.~~ Answered in Phase 10: `PUT /v3/payment/refund/{orderId}` (see decision log and docs/learning/phase-10-refunds.md). | Done |
| Kashier: what a refund FAILURE means. The refunds guide says "No money moved"; OpenAPI says "your account is credited with the refund amount". We follow the guide. | Ask Kashier |
| Kashier: for a full refund, send `transaction: {}`, no `transaction`, or the full amount? We send the full amount. | Ask Kashier |
| Kashier: payload of `refund` / `partial_refund` webhooks (no example published), so they could settle PENDING refunds automatically. | Ask Kashier |
| Kashier: an endpoint to read one refund's status (for PENDING refunds). Not found in the docs. | Ask Kashier |
| Telr: the Transaction Advice content type (form or JSON). Both are accepted. | Telr test-mode run |
| Telr: which Merchant Admin secret signs `tran_check`. | Telr test-mode run |
| Telr: does `check` ever return `order.transaction` (the transaction ref)? Refunds use the ref from the advice until then. | Telr test-mode run |
| Telr: meaning of order status -4 "Replaced" (treated as pending). | Ask Telr |
| Telr: amount format for 0- and 3-decimal currencies (JPY, KWD, BHD, OMR, JOD). | Telr test-mode run |
| Telr: the real XML refund answer, and the HTTP status of a decline. | Telr test-mode run |
| Telr: can staging and production use separate stores (one advice URL per store)? | Ask Telr |
| Telr: is the Remote API enabled for our store, and from which fixed IP? | Ask Telr |
