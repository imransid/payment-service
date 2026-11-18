# How to add a new payment gateway

The rest of the service (payments, refunds, webhooks, reconciliation, the client API) only talks to gateways through one interface: `PaymentProviderPort` in `src/modules/gateways/application/payment-provider.port.ts`. Adding a gateway means writing one adapter folder and registering it. Nothing outside `src/modules/gateways/` changes.

Two worked examples:
- Kashier (`src/modules/gateways/providers/kashier/`): webhook URL per connection, JSON webhooks, the gateway enforces our checkout expiry.
- Telr (`src/modules/gateways/providers/telr/`): one webhook URL per merchant account, form webhooks, errors sent with HTTP 200, no checkout expiry, XML refunds.

## 0. Read the gateway's docs first

- Find, for each thing below, the exact endpoint, fields and statuses in the gateway's own docs:
  1. create a hosted checkout;
  2. read a payment's status;
  3. refund;
  4. verify a webhook signature;
  5. the webhook payload.
- Never guess a field. Save the documented examples as fixtures in `test/fixtures/<gateway>/`, with a `SOURCES.md` saying where each one comes from (see `test/fixtures/kashier/SOURCES.md`).
- Write down what is unclear as an open question in `docs/SPEC.md` section 15.

## 1. Create the adapter folder

`src/modules/gateways/providers/<name>/`:

| File | What it holds |
|---|---|
| `<name>-credentials.ts` | Which credential fields an admin enters, and their validation. Throw `DomainError('INVALID_CREDENTIALS', ...)` with a message that never echoes the values. |
| `<name>-status.ts` | A map from the gateway's status words to ours: `PENDING`, `ON_HOLD` (authorised but held for review at the gateway), `SUCCEEDED`, `FAILED`, `EXPIRED` or `CANCELLED`. **Unknown words map to PENDING**: never succeed or fail on a word you don't know (reconciliation asks again later). |
| `<name>-webhook.ts` | Signature check (constant-time comparison) and parsing into `NormalizedProviderEvent`. Decide from the reported status, never from the event name alone. |
| `<name>-refund.ts` | Refund request body and answer parsing, if the gateway has refunds. Unknown words map to PENDING. |
| `<name>.provider.ts` | The class implementing `PaymentProviderPort`. |

### The methods, and the rules each must follow

- `name`: a lowercase id such as `"paymob"`. It appears in webhook URLs and in the API.
- `capabilities()`:
  - `refunds` and `partialRefunds`: be honest. With `refunds: false`, refund requests get `REFUND_NOT_SUPPORTED_BY_PROVIDER` and nothing else needs to change.
  - `connectedAccounts`: whether the gateway can pay a seller's sub-account.
  - `currencies`, `methods`, and `credentialFields` (the admin sees these in `GET /v1/admin/providers`).
  - `enforcesCheckoutExpiry`: true when the gateway closes the checkout at our `expiresAt`. With false, reconciliation keeps asking about attempts it expired for 24 hours (the late sweep), so a late payment still counts.
  - `webhook`: how webhooks arrive.
    - `routing: 'per-connection-url'`: you hand the gateway a URL per payment or connection: `/v1/webhooks/<name>/<connectionId>` (Kashier).
    - `routing: 'per-account-url'`: one URL per merchant account, entered in the gateway's dashboard: `/v1/webhooks/<name>` (Telr). You must then implement `peekOrderReference`.
    - `duplicateStatus`: 409 or 200, whatever the gateway treats as "received" for a repeated event.
    - `bodyFormats`: `json` and/or `form`.
- `validateCredentials(input)`: returns the clean credentials to encrypt and store.
- `accountRef(credentials)`: the merchant account the credentials belong to (Kashier `merchantId`, Telr `storeId`). Not secret. Once a connection has payments, an admin can only replace its credentials with ones of the same account.
- `createCheckout(input, credentials)`:
  - Send `input.orderReference` as the gateway's order or merchant reference. It is unique per attempt; webhooks and the return page find the attempt by it.
  - Send `input.returnUrl` as the redirect after payment, and `input.webhookUrl` if the gateway takes a per-payment webhook URL.
  - Send `input.expiresAt` if the gateway supports expiry.
  - Amounts: `input.amount` is `Money` in minor units. Convert with `amount.toMajorString()` or `Money.fromMajorString()`, never with floats.
  - **Never retry this POST**: a retry can create a second checkout.
- `getPaymentStatus(input, credentials)`:
  - Return the normalized status, the gateway's own word, and `paidAmount` (required for SUCCEEDED; the amount check moves mismatches to review).
  - Also return the gateway's order or transaction ids if it has them (refunds need them).
  - Refuse an answer that belongs to another order reference.
- `refund(input, credentials)`:
  - **2xx:** return SUCCEEDED, FAILED or PENDING.
  - **A clear refusal (4xx):** return FAILED, because no money moved.
  - **No answer, a timeout or a 5xx:** **throw** a retryable `ProviderRequestError`. The outcome is unknown, so the refund stays PENDING for an admin, and is never retried automatically.
- `verifyWebhook(rawBody, headers, credentials)`: work on the raw bytes (`req.rawBody`), never on re-serialized JSON.
- `parseWebhook(body)`: return a `dedupeKey` of the form `<name>:<transactionId>:<outcome>`. If the status answer has no transaction id but refunds need one (Telr), return it as `paymentTransactionRef`: it is recorded only after the signature check.
- `peekOrderReference(body)` (optional, required for `per-account-url`): our order reference, read before the signature check, only to find the connection whose credentials then verify the webhook.
- `sanitizeWebhookPayload(body)` (optional): drop personal data you do not need (billing name, address) before the raw webhook is stored.
- Gateways that report errors with HTTP 200 (Telr) must check the body for the error, not just the HTTP status.

### Errors

Throw `ProviderRequestError(name, message, retryable, { httpStatus })` for every failed call:
- **retryable:** timeouts, network errors, 5xx and 429; a fallback connection may be tried;
- **not retryable:** bad credentials and rejected input.

Messages must never contain credentials or card data. Use a helper like Kashier's `safeErrorMessage`, which masks card numbers and keeps the message short.

### HTTP

Use the injected `HttpClient` (`src/shared/infrastructure/http/http-client.ts`):
- give every call a `timeoutMs`;
- only GETs are retried (set `retries`). A read-only status call that is a POST (Telr `check`) can set `safeToRetry: true`.

Credentials are passed in for one call and must never be stored on the class or logged.

## 2. Register it

In `src/modules/gateways/gateways.module.ts`:
1. Add a provider factory for the new class (inject `HttpClient` and anything else it needs).
2. Add it to the `ProviderRegistry` list in the same file.

That's all the wiring:
- the admin API accepts the new `provider` name for gateway connections;
- the selector can route payments to it;
- webhooks arrive at the URL its webhook profile asks for (shown as `webhookUrl` on each connection);
- reconciliation checks its pending payments;
- refunds go through it.

## 3. Test it

1. **The shared contract** (`src/modules/gateways/providers/payment-provider.contract.ts`): call `describeProviderContract('<name>', harness)` at the end of your spec, with the gateway's documented answers. It checks the rules every adapter must follow (retryable errors, unknown statuses, refusals, signatures, no secrets in messages). See the end of `kashier.provider.spec.ts` and `telr.provider.spec.ts`.
2. **Gateway-specific tests** (`<name>.provider.spec.ts`): a fake `fetch` answers with the documented fixtures. Check:
   - the exact request (method, URL, headers, body) against the docs' example;
   - every status mapping, including unknown words;
   - errors (4xx not retryable, 5xx and timeouts retryable, POST never retried);
   - the webhook signature against a documented test vector, if the gateway publishes one.

   See `kashier.provider.spec.ts` and `kashier-webhook.spec.ts`.
3. **A fake API for e2e** (`test/utils/fake-<name>.ts`): answers the gateway's endpoints with the documented shapes, so the real adapter runs in e2e tests (see `test/utils/fake-kashier.ts`).
4. **E2E tests:**
   - create a payment with a connection of the new provider;
   - pay through the fake API;
   - the return page;
   - a signed webhook;
   - a refund;
   - reconciliation.

   See `test/telr.e2e-spec.ts` (everything in one file), or `test/webhooks.e2e-spec.ts`, `test/refunds.e2e-spec.ts` and `test/jobs.e2e-spec.ts` for Kashier.
5. **Optional live sandbox test,** which only runs when sandbox keys are in `.env` (see `test/kashier-live.e2e-spec.ts`). Never put real keys in committed files.
6. **Postman:** add an "Add <name> test connection" request in `00 Setup`, using environment secrets for the keys.

## 4. Document it

- `docs/learning/phase-NN-<name>.md`: every field used, with its source (the docs page or OpenAPI line). Follow `docs/learning/phase-06-kashier.md`.
- `docs/SPEC.md`:
  - decisions in section 14;
  - open questions in section 15;
  - the gateway's facts in a section next to "7. Kashier adapter details".
- `.env.example`: placeholders (empty) for any sandbox keys used by the optional live test.

## Checklist

- [ ] Every field and status comes from the gateway's docs, with fixtures and sources.
- [ ] Unknown statuses map to PENDING, for payments and for refunds.
- [ ] `capabilities()` declares `enforcesCheckoutExpiry` and the webhook profile; `accountRef()` names the merchant account.
- [ ] The shared contract suite passes.
- [ ] The checkout POST and the refund are never retried; every call has a timeout.
- [ ] `paidAmount` is returned for SUCCEEDED and read with `Money`, never floats.
- [ ] The webhook signature is verified on raw bytes, in constant time.
- [ ] No credentials or card data in errors, logs or stored answers.
- [ ] `capabilities()` is honest (refunds, partial refunds, currencies).
- [ ] Contract tests, fake API, e2e, Postman connection request.
- [ ] Learning doc, SPEC decisions and open questions.
- [ ] `npm run gate` passes.
