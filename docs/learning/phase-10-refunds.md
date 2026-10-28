# Phase 10: Refunds and admin payment tools

What this phase added:
- **Client refunds:**
  - `POST /v1/payments/:id/refunds`, full or partial, with an Idempotency-Key;
  - `GET /v1/payments/:id/refunds/:refundId`.
- **The Kashier refund call:** `PUT /v3/payment/refund/{orderId}`, every field taken from the docs.
- **Admin: Payments:**
  - search across client apps;
  - one payment, with its gateway references;
  - resolve a payment in REQUIRES_REVIEW;
  - settle a refund the gateway never confirmed.
- **Fake gateway switches** for refund outcomes, so every path can be tested without real money.

## The flow of a refund

1. **Reserve.** The refund is saved as PENDING before any gateway call (`Payment.requestRefund`). Its amount counts as used straight away, and the save uses optimistic locking, so three refunds of 60.00 sent at the same time on a 100.00 payment can never all go through. One wins; the others get 422 `REFUND_EXCEEDS_REFUNDABLE` (or 409 `CONCURRENT_MODIFICATION`).
2. **Check what the gateway can do.**
   - No refunds through its API: 422 `REFUND_NOT_SUPPORTED_BY_PROVIDER`.
   - Full refunds only, and this one is partial: 422 `PARTIAL_REFUND_NOT_SUPPORTED`.

   This happens inside the same step, so nothing is saved when it fails.
3. **Ask the gateway,** outside any transaction (a slow gateway must not hold a database connection).
4. **Settle from the answer:**

   | Gateway answer | Refund | Payment | Client app gets |
   |---|---|---|---|
   | done | SUCCEEDED | PARTIALLY_REFUNDED or REFUNDED | `payment.refunded` |
   | refused (Kashier 4xx, or FAILURE) | FAILED, amount freed | unchanged | `payment.refund_failed` |
   | pending | PENDING, gateway reference kept | unchanged, amount stays reserved | nothing yet |
   | no answer, or 5xx | PENDING | unchanged, amount stays reserved | nothing yet |

5. **Answer.** The answer is always 201 with `status`, because the refund exists whatever happened. The client app must read `status`, not only the HTTP code.

### Why "no answer" is not FAILED
After a timeout or a 5xx, nobody knows whether Kashier moved the money. If we called it FAILED, the amount would be freed and the client app could refund again, which risks paying the customer twice. The refund stays PENDING with its amount reserved, and an admin settles it:
1. `GET /v1/admin/payments?hasPendingRefund=true` lists these payments.
2. The admin checks the Kashier dashboard.
3. `POST /v1/admin/payments/:id/refunds/:refundId/resolve` with SUCCEEDED (plus the gateway refund id, unless the gateway already gave one) or FAILED, and a note.

It is audit logged, and the client app gets the webhook.

## Kashier fields used, and where each comes from

Sources:
- **REF:** https://developers.kashier.io/docs/accept-payments/refunds
- **OAS:** https://developers.kashier.io/openapi.yaml
- **Fixtures:** `test/fixtures/kashier/` (see SOURCES.md there)

| Field or rule | Value we use | Source |
|---|---|---|
| Endpoint | `PUT /v3/payment/refund/{orderId}` | OAS `refundOrder`: "This is the same operation as `PUT /v3/orders/{orderId}` with `apiOperation: REFUND`, one hop closer." |
| Host | `test-api.kashier.io` / `api.kashier.io` (same as sessions) | OAS default server; this path declares no servers of its own |
| Path id | Kashier order id (`data.orderId` from the session payment, saved on the attempt as `providerOrderId`) | REF: "The only path parameter is the Kashier order ID" |
| Auth | `Authorization: <secret key>`, no `api-key` | REF: "Refund, void and capture authenticate with the `Authorization` secret key … and a refund additionally needs the refund permission on that key's role." |
| `apiOperation` | `"REFUND"` | OAS `RefundRequest` (required, enum REFUND); fixture `refund-request.json` |
| `reason` | our refund reason, sent only when given | REF: "`reason` is optional." |
| `transaction.amount` | a number in major units (25 for 25.00 EGP), always sent, also for a full refund | OAS `RefundRequest`: "amount: number", "The amount to be refunded. It is not permitted for the refund amount to exceed the amount of the original transaction."; OAS marks `transaction` as required; examples use `3` and `10` |
| `transaction.targetTransactionId` | **not sent** | REF mentions it, but OAS `RefundRequest` does not list it; leaving it out "Kashier refunds against the order's pay transaction" (REF) |
| Top-level `status` | `SUCCESS` means Kashier processed the request | OAS `OrderOperationResult` |
| `response.status` | SUCCESS: SUCCEEDED; FAILURE: FAILED; PENDING: PENDING; REFUNDED or PARTIALLY_REFUNDED (OAS wording): SUCCEEDED; any other word: PENDING | REF status table; OAS text "the resulting order state is inside `response.status`" |
| `response.transactionId` | saved as the refund's `providerRefundId` | fixture `refund-response.json` (`TX-69827599`) |
| `messages.en` | the failure message we show | fixture, and the error shapes in the dashboard API docs |
| HTTP 401 | refused: the key's role lacks the refund permission | OAS: "a role that can read transactions but not refund them fails here with a 401, not a 403" |

**Not used, and why:**
- **The full response.** We keep only `status`, `response.status` and `transactionId`. The rest has masked card data and bank details we don't need.
- **Refund webhooks** (`refund` and `partial_refund` events). They are stored and acknowledged (Phase 8) but don't change refunds. There is no published example of their payload, so we can't match them to our refunds with confidence. This is an open question.

**Conflicts in Kashier's own docs, and what we chose:**
- **REF says omit `amount` for a full refund, but OAS requires `transaction`.** We always send `transaction.amount`, because both texts allow that.
- **OAS says FAILURE means "your account is credited with the refund amount".** REF says "No money moved". We follow REF (FAILED frees the amount) and list it as an open question.

## Files

### `src/modules/gateways/providers/kashier/kashier-refund.ts`
- **What:** `kashierRefundBody` and `parseKashierRefundResponse`.
- **Why this way:** pure functions, tested against the documented examples. Unknown words map to PENDING, never to a final state.
- **Specific:** to Kashier.

### `kashier.provider.ts` (`refund`)
- **What:** the HTTP call.
  - A 4xx means FAILED with Kashier's message (no money moved), and 401 explains the missing refund permission.
  - A 5xx or a timeout throws a retryable error. The use case turns it into "outcome unknown".
  - The PUT is never retried: a second PUT could refund twice.

### `fake-payment.provider.ts`
- **What:** new credential switch `"refunds": "decline" | "pending" | "unavailable"`.
- **Why:** e2e tests and Postman can produce every refund outcome on demand.
- **The changed test:** the old test was named "accepts only its two credential shapes". It now checks the new switch too. Its earlier checks stay exactly as they were (`{}` still gives `{ behaviour: "normal" }`), so nothing was weakened.

### `payment-provider.port.ts`
- **What:** `ProviderRefundResult` gains `failureCode`, and a comment explains when to return PENDING and when to throw.

### `src/modules/payments/domain/payment.ts`
- **What:**
  - `recordRefundReference`: a pending refund keeps the gateway's id;
  - `resolvePendingRefund`: admin settlement, which needs a note, plus a gateway reference to confirm unless one exists.
- **Why in the domain:** the totals and the "only once" rule live here, next to `completeRefund` and `failRefund`.

### `src/modules/payments/application/refund-policy.ts`
- **What:** `assertRefundSupported(capabilities, provider, isPartial)`.
- **Why:** pure, so every combination is unit tested.
- **Reusable:** yes. It works for any future gateway.

### `.../use-cases/create-refund.use-case.ts`
- **What:** reserve, ask, settle (see the flow above).
- **If the attempt has no gateway order id:** it asks the gateway's status API for it first.
- **Reusable:** yes. It works for any gateway through `PaymentProviderPort`.

### `.../use-cases/get-refund.use-case.ts`
- **What:** one refund, scoped to the client app.

### `.../use-cases/resolve-payment-review.use-case.ts` and `resolve-pending-refund.use-case.ts`
- **What:** the admin actions, each saved with its audit entry in one transaction.
- **On a clash with another writer:** they retry.

### `src/modules/payments/application/payment-lookup.ts`
- **What:** adds `loadPaymentForAdmin`, which has no tenant scope because admins see every app.

### `payment.repository.ts` and `prisma-payment.repository.ts`
- **What:** `search(filter)`, the admin list.
- **Filters:** client app, status, mode, order id, and `hasPendingRefund` (a refund with status PENDING).

### Interface
- **`refunds.controller.ts`:** the client endpoints (tag Refunds).
- **`admin-payments.controller.ts`:** the admin endpoints (tag Admin: Payments).
- **`refund.dto.ts` and `admin-payment.dto.ts`:** request and response shapes. Admin DTOs add the gateway references (session, order, transaction and refund ids), which client apps never see.
- **`payment.mapper.ts`:** split into `toAttemptDto`, `toRefundDto` and `toAdminPaymentDto`.

### `test/utils/fake-kashier.ts`
- **What:** now also answers `PUT /v3/payment/refund/{orderId}` with the documented example (or a chosen HTTP error), and records each call.
- **Why:** the e2e test runs the real Kashier adapter end to end.

## Tests

**Unit tests:**
- **Kashier refund contract:** documented body, live host, full refund amount, the documented response, order states, FAILURE, PENDING and unknown words, 4xx, 401, 5xx and timeout without retry, a missing order id.
- **Fake gateway switches.**
- **Domain:** a pending refund keeps its reference; admin confirm or fail, with the note and reference rules.
- **`refund-policy`.**

**E2E (`test/refunds.e2e-spec.ts`):**
- partial, then the rest;
- too much;
- three refunds at once;
- 400s;
- an unpaid payment;
- idempotency replay;
- tenant isolation;
- a declined refund;
- pending, then admin confirm;
- no answer, then admin fail;
- Kashier through the real adapter (success, 4xx, 5xx, pending);
- admin search, review resolution to all three targets, validation, 404 and 401.

**Postman:**
- "03 Refunds": partial, replay, get, too much, the rest, again, and the refund webhooks.
- "06 Admin: payments, review, pending refunds": review from start to end, then a second app whose refunds stay pending, settled by an admin.
