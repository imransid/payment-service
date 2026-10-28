# Phase 6: Kashier adapter (create checkout and get status)

What this phase added:
- The real Kashier calls for creating a hosted checkout (Payment Session) and reading its true status.
- A small HTTP client with timeouts and safe retries.
- Contract tests that run the adapter against Kashier's own documented examples.
- An optional live sandbox test.

Refunds (Phase 10) and webhooks (Phase 8) are added to the same adapter later.

## How the facts were gathered

Before any code, the official docs were read:
- the page index at https://developers.kashier.io/llms.txt;
- every relevant page, as Markdown (append `.md` to the page URL);
- the OpenAPI spec at https://developers.kashier.io/openapi.yaml.

The examples used by the tests are copied into `test/fixtures/kashier/`, unchanged except that em and en dashes in quoted text became plain hyphens (the no-dash rule applies to every file). `test/fixtures/kashier/SOURCES.md` names the page or OpenAPI path (with line numbers) for each one. `openapi-excerpt.yaml` holds the relevant OpenAPI parts.

## Every Kashier field and value the adapter uses

Short names for the sources:
- **SESS:** https://developers.kashier.io/docs/accept-payments/payment-sessions
- **OAS:** https://developers.kashier.io/openapi.yaml
- **KEYS:** https://developers.kashier.io/docs/get-started/api-keys
- **AUTH:** https://developers.kashier.io/docs/dashboard-api/authentication
- **LIVE:** https://developers.kashier.io/docs/get-started/going-live
- **CA:** https://developers.kashier.io/docs/accept-payments/connected-accounts
- **ERR:** https://developers.kashier.io/docs/dashboard-api/error-responses

| What | Value or field | Source |
|------|----------------|--------|
| Test host | `https://test-api.kashier.io` | LIVE (hosts table), SESS ("TEST-URL") |
| Live host | `https://api.kashier.io` | LIVE, SESS ("LIVE-URL") |
| Secret key header | `Authorization: <secret key>` (raw, not "Bearer") | OAS `securitySchemes.secretKey`, AUTH, KEYS |
| Payment API key header | `api-key: <payment API key>` (create session only) | SESS headers table, KEYS |
| Create session | `POST /v3/payment/sessions` | SESS, OAS `CreatePaymentSessionRequest` |
| `expireAt` | ISO 8601, future (we send our attempt expiry) | OAS: "Must be a future ISO 8601 timestamp." |
| `maxFailureAttempts` | `3` | OAS (required), SESS example uses 3 |
| `amount` | decimal string, `"100.00"` (from `Money.toMajorString`) | OAS "amount: string", every example |
| `currency` | `EGP`, `USD`, `GBP`, `EUR` | OAS enum |
| `order` | our attempt's order reference (unique per attempt) | OAS, SESS ("Kashier rejects a duplicate order reference ... ERR_ORD_02") |
| `merchantId` | `MID-<digits>-<digits>` | OAS: "e.g., MID-123-123" |
| `merchantRedirect` | our `/v1/checkout/return/:attemptId` URL | OAS (required) |
| `type` | `"one-time"` | SESS example, QS: "one-time here" |
| `display` | `en` or `ar` | OAS enum |
| `customer.email`, `customer.reference` | from the payment | OAS `Customer`, QS: "At minimum an email and your own reference" |
| `allowedMethods` | `"card,wallet"` | OAS: "e.g. card,wallet"; SESS: test mode forces card and wallet |
| `description` | cut to 119 characters | OAS: "must be less than 120 characters" |
| `serverWebhook` | our `/v1/webhooks/kashier/:connectionId`, only when https | OAS `serverWebhook` |
| `connectedAccount.merchantId` | the payee's `providerAccountRef` | CA: "passing the connected account's merchant ID as connectedAccount.merchantId" |
| Session id in response | `_id` | OAS `getPaymentSessionById`: "returned as `_id` by Create payment session" |
| Checkout URL in response | `sessionUrl` | OAS `PaymentSession.sessionUrl` |
| Get status | `GET /v3/payment/sessions/{sessionId}/payment` (Authorization only) | SESS step 3, OAS `getPaymentSession` |
| Status envelope | `{ message, data }` | OAS example (`get-session-payment-response.json`) |
| `data.status` | session status (enum below) | OAS `PaymentSessionDetails.status`, `SessionStatus` |
| `data.merchantOrderId` | must equal our order reference | OAS: "The merchant's custom order reference." |
| `data.amount`, `data.currency` | decimal string and code: what we compare | OAS `PaymentSessionDetails` |
| `data.orderId` | Kashier's order id, `"NA"` until there is one (stored for refunds) | OAS: "may be "NA" if not applicable" |
| Error shapes | `messages.en`, `message`, `error.cause`, `error` | ERR |

### Session status to our status

From OAS `SessionStatus`: "A session starts CREATED, becomes OPENED when the customer lands on the payment page, PENDING while an attempt is in flight, and then settles into one of the final states."

| Kashier | Ours | Why |
|---------|------|-----|
| CREATED, OPENED, PENDING | PENDING | not finished |
| AUTHORIZED | PENDING | authorized but not captured: no money moved yet |
| PAID | SUCCEEDED | the paid state |
| REFUND_PENDING, PARTIALLY_REFUNDED, REFUNDED | SUCCEEDED | the payment itself did succeed; our refunds track the rest |
| FAILED, REJECTED | FAILED | |
| EXPIRED | EXPIRED | "what the session reaches on its own at expireAt" |
| ABANDONED, VOIDED, REVERSED | CANCELLED | ended without captured money; the domain treats it as a failure the customer can retry |
| anything else | PENDING | never decide on a word we do not know; reconciliation asks again |

A unit test reads the enum from the OpenAPI excerpt and fails if Kashier adds or removes a status.

## Files

### `src/shared/infrastructure/http/http-client.ts`
- **What:** one wrapper around native `fetch`, with a timeout on every call (default 15 seconds).
- **Why this way:**
  - Only GET is retried: up to 2 extra tries, on network errors and 5xx, with backoff. A retried POST could create a second checkout session.
  - Error messages name the host only, never the URL.
  - `fetch` and `sleep` are injected, so tests run instantly.
- **Without it:** a slow gateway could hang requests, and each adapter would reinvent retries.
- **Reusable:** yes.

### `src/modules/gateways/providers/kashier/kashier.provider.ts`
- **What:** `createCheckout` and `getPaymentStatus`, built from the table above.
- **Why this way:**
  - **The status call refuses a session whose `merchantOrderId` is not our order reference.** So the wrong session can never be applied to a payment.
  - **An unreadable paid amount is left out**, so the domain sends the payment to review instead of succeeding (spec 8.8).
  - **Errors become `ProviderRequestError`:** 5xx, 429 and timeouts are retryable (a fallback connection can be tried), and 4xx is not.
  - **No secrets in errors or logs:** error messages quote Kashier's text, masked and capped at 200 characters, and never the credentials.
- **Specific:** to Kashier.

### `src/modules/gateways/providers/kashier/kashier-status.ts`
- **What:** the mapping table above, kept in its own file so it is easy to review against the docs.

### `test/fixtures/kashier/*`
- **What:** the docs' own examples, used by the contract tests and listed with their sources in `SOURCES.md`.

### `test/kashier-live.e2e-spec.ts`
- **What:** an optional check against Kashier's test environment.
- **Why this way:**
  - It runs only when `KASHIER_TEST_SECRET_KEY`, `KASHIER_TEST_API_KEY` and `KASHIER_TEST_MERCHANT_ID` are in `.env`, and skips cleanly otherwise.
  - It creates one real test session for 1.00 EGP and reads it back as PENDING.
  - It never opens or pays the checkout page.
- **During this run:** the keys were not set, so it was skipped.

## Things the docs do not settle (decision log and open questions)

- **`connectedAccount` shape.** The Connected accounts guide sends an object (`{ "merchantId": "MID-..." }`), while the OpenAPI types it as a string. We follow the guide and your brief. Only a real connected-account payment can confirm it.
- **Commission or fee split for connected accounts:** not documented anywhere. Not built (as decided).
- **Who refunds a connected-account payment, and where that money settles:** not documented.
- **Amounts in a final (PAID) status response:** only a PENDING example is published. We read `data.amount` the same way as the request (`"100.00"`).
- **The `06/25` test expiry:** the testing page lists `06/25` as approved, even though the date has passed. Only your manual browser test confirms it.

## Tests

- **HTTP client:** JSON in and out, GET retries, no POST retry, timeouts that name only the host, non-JSON bodies.
- **Kashier contract tests:**
  - the exact path, headers and body of create session;
  - every field we send appears in the documented request example (or the Connected accounts guide);
  - the live host, and no localhost webhook URL;
  - the documented 400 error, 5xx and timeouts (retryable), and no POST retry;
  - status: the documented PENDING example, PAID with amount and order id, an unreadable amount, the wrong order, GET retry, and 404;
  - all 15 status mappings, plus the enum check against the OpenAPI excerpt.
