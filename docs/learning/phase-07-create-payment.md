# Phase 7: Create payment, idempotency and the checkout return

What this phase added: the client API for payments, Idempotency-Key handling, the return URL allowlist check, the public checkout return endpoint, and the fake gateway's checkout pages.

The client API covers:
- create;
- get;
- find by order id;
- retry;
- cancel.

## The flow, end to end

1. **Create.** The client app calls `POST /v1/payments` with an `Idempotency-Key`. We check, in order:
   - the `returnUrl` against the app's allowlist;
   - the amount and currency;
   - that the selector can find a gateway connection.

   Then the payment is stored. A second payment for the same `externalOrderId` gets 409.
2. **Checkout.** `CheckoutStarter` calls the chosen gateway, outside any database transaction. The gateway gets:
   - our attempt id as the order reference;
   - `PUBLIC_BASE_URL/v1/checkout/return/:attemptId` as the redirect;
   - `PUBLIC_BASE_URL/v1/webhooks/:provider/:connectionId` as the webhook.

   On a retryable failure it tries the next fallback connection. Every attempt is kept.
3. **Customer pays** on the gateway's page.
4. **Return.** The gateway sends the browser to `/v1/checkout/return/:attemptId`. We ignore what the browser brings, ask the gateway for the real status (`PaymentStatusSync.syncAttempt`), apply it, and redirect (303) to the client app's `returnUrl` with `?paymentId=...&status=...`.
5. **Confirm.** The client app confirms with `GET /v1/payments/:id`, or our webhook (Phase 9).

## Files

### `src/modules/payments/application/checkout-starter.ts`
- **What:** tries connections in order, starts the attempt on success, and records failed attempts.
- **Why this way:**
  - The gateway call is outside any transaction, so a slow gateway never holds database locks.
  - Only retryable errors fall back; a rejected request (bad credentials) stops.
  - If nothing works, the payment is still saved (status CREATED, failed attempts listed), and the client gets 502 `PROVIDER_UNAVAILABLE` with the `paymentId`, so it can call retry later.
  - Credentials are decrypted right before the call and never stored.
- **Reusable:** the pattern is.

### `src/modules/payments/application/payment-status-sync.ts`
- **What:** the one place where gateway news changes a payment. `syncAttempt` asks the gateway; `applyOutcome` applies an outcome. On `CONCURRENT_MODIFICATION` it reloads and applies again, up to 3 times.
- **Why this way:** the return page, webhooks (Phase 8) and reconciliation (Phase 11) share it, so the rules live in one place.

### `src/modules/payments/application/payment-lookup.ts`
- **What:** `loadPaymentForClient` is the tenant-safe loader. A payment of another app, or of the other mode, is "not found".
- **Why this way:** a test key never sees live payments, and ids of other tenants reveal nothing.

### `src/modules/payments/application/use-cases/*`
- **What:** create, retry, cancel, get by id and get by order id.
- **Why this way:** retry also works from CREATED (when every gateway was down at creation), and keeps the same payment id. Cancel retries on a concurrent change.

### `src/shared/interface/idempotency/*` and `src/shared/infrastructure/idempotency/*`
- **What:** `@Idempotent()` adds the interceptor and the required `Idempotency-Key` header to Swagger.
- **How the interceptor works:**
  - The request hash is SHA-256 of the method, path and body, as canonical JSON (keys sorted), so key order in the body does not matter.
  - Same key and same hash returns the stored response, with the header `Idempotent-Replayed: true`.
  - Same key with a different hash returns 422 `IDEMPOTENCY_KEY_REUSED`.
  - A request still running gets 409.
  - What is stored: successful responses, and 502 `PROVIDER_UNAVAILABLE` (the payment exists, so a repeat must not make another).
  - Any other error releases the key, so the client can fix its input and retry with it.
  - The unique index on (clientAppId, key) makes two simultaneous requests safe.
  - The store writes outside the request's transaction, so the record survives a rollback.
- **Reusable:** yes.

### `src/modules/payments/interface/*`
- **What:** `PaymentsController` (Payments tag, `x-api-key`), `CheckoutReturnController` (public), DTOs and the mapper.
- **Why this way:**
  - The create response has `paymentId`, `status`, `checkoutUrl` and `expiresAt` (as the spec asks), plus the full payment.
  - Amounts are minor units everywhere.
  - Swagger has named examples: an EGP payment with Kashier, a marketplace payment for a salon, and the fake gateway.
  - The mapper never includes raw gateway responses or credentials.

### `src/modules/gateways/providers/fake/fake-gateway.controller.ts` and `fake-gateway.module.ts`
- **What:** the fake gateway's "hosted checkout":
  - an HTML page with Pay, Decline and Cancel links (`showFakeCheckout`, `payFakeCheckout`);
  - a JSON endpoint for Postman and tests (`completeFakeCheckout`).
- **Why this way:** the module is loaded with `ConditionalModule.registerWhen(..., FAKE_PROVIDER_ENABLED === 'true')`, so in production these routes do not exist. The committed `docs/openapi.json` is exported with the fake turned off.

### `src/shared/infrastructure/prisma/prisma-transactions.ts`
- **What changed:** interactive transactions now wait up to 10 seconds for a connection and may run up to 30. Prisma's defaults are 2 and 5 seconds.
- **Why:** under load, the defaults turned a briefly busy pool into 500 errors. The e2e suite exposed this when several test files ran at once.

## Settings added

- **`CHECKOUT_TTL_MINUTES`:** how long a checkout stays open at the gateway. Default 60, from 5 to 1440.

## Tests

- **`test/payments.e2e-spec.ts`:**
  - happy path through the fake gateway, return redirect (origin, paymentId, status, the app's own query kept), outbox events;
  - lookup by order id;
  - amount mismatch goes to review;
  - idempotency: replay, 422 on a different body, 400 without the key, key freed after a validation error, keys per app;
  - duplicate order (409), the allowlist (including look-alike hosts and http), no gateway for a currency or provider, unknown fields;
  - decline, retry and cancel; paid after cancel goes to review;
  - fallback with both attempts kept; every gateway down: 502 with paymentId, replay of the 502, then retry after adding a connection;
  - **tenant isolation:** app B cannot read, find, retry or cancel app A's payment;
  - **mode isolation:** a live key does not see test payments;
  - marketplace payee rules;
  - the fake checkout page and its redirect, and an unknown checkout (404).
- **Docs guard:** the checkout return and fake gateway endpoints are on the explicit public list.
- **Unit:** canonical JSON.
- **E2E timeouts:** raised to 30 seconds per test, because these tests make real HTTP and database calls with several files in parallel.
- **Postman:**
  - **01 Happy path:** create, replay, get, find, pay at the fake gateway, return redirect, then SUCCEEDED. Fake-only steps are skipped when `paymentProvider = kashier`.
  - **02 Failure and retry:** decline, return, retry, cancel, then cancel again (409).
  - **05 Security checks:** no Idempotency-Key, key reused with a different body, duplicate order, returnUrl outside the allowlist, app B reading app A's payment.
  - Fixed a test bug: the Postman sandbox has no `URL` class, so redirect checks use plain string checks.
