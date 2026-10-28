# Fixture sources

All fixtures come from the official Kashier docs (downloaded 2026-10-28 into `../raw/`). No values were invented or edited.

How each one was extracted:
- **Markdown-sourced** (`md`): the JSON text was copied byte-for-byte from the code block (or from the `curl --data '…'` / `-d '…'` argument) of the page's `.md` file. Only the surrounding curl wrapper was removed. Each file was checked with a JSON parser.
- **OpenAPI-sourced** (`oas`): the `value` of the named `examples` entry in `raw/openapi.yaml`, converted from YAML to JSON. Unquoted YAML plain scalars were mapped this way: integers and floats became JSON numbers, `true`/`false` became booleans, and `null`/empty became `null`. Unquoted YAML timestamps (e.g. `2025-01-28 17:27:32.359000+00:00`) were kept as their **literal text** in a JSON string, not reformatted. One side effect: `merchantOrderId: 71754213106` in `get-transaction-details-response.json` is unquoted in the YAML, so it is a JSON number.

| Fixture | Kind | Source |
|---|---|---|
| `create-session-request.json` | md | https://developers.kashier.io/docs/accept-payments/payment-sessions - "Step 1: Create a payment session", the curl `--data` body (raw/accept-payments__payment-sessions.md lines 20-53) |
| `create-session-request-quickstart.json` | md | https://developers.kashier.io/docs/get-started/quickstart - "2. Create a payment session", the curl `--data` body (raw/get-started__quickstart.md lines 22-35) |
| `create-session-request.openapi.json` | oas | https://developers.kashier.io/openapi.yaml - `paths./v3/payment/sessions.post.requestBody.content.application/json.examples.createSession.value` (raw/openapi.yaml lines 104-137) |
| `create-session-response.json` | oas | openapi.yaml - `paths./v3/payment/sessions.post.responses.200.content.application/json.examples.created.value` (lines 146-196) |
| `get-session-payment-response.json` | oas | openapi.yaml - `paths./v3/payment/sessions/{sessionId}/payment.get.responses.200.content.application/json.examples.pending.value` (lines 373-400) |
| `get-session-by-id-404-response.json` | oas | openapi.yaml - `paths./v3/payment/sessions/{sessionId}.get.responses.404.content.application/json.examples.notFound.value` (lines 284-291) |
| `refund-request.json` | md | https://developers.kashier.io/docs/accept-payments/refunds - "Create a refund", the curl `-d` body (raw/accept-payments__refunds.md). The same body is the `refund` example of `PUT /v3/orders/{orderId}` in openapi.yaml (lines 906-912) |
| `refund-request-dashboard-host.json` | oas | openapi.yaml - `paths./v3/payment/refund/{orderId}.put.requestBody.content.application/json.examples.partialRefund.value` (lines 1448-1454) |
| `refund-response.json` | oas | openapi.yaml - `paths./v3/orders/{orderId}.put.responses.200.content.application/json.examples.refund.value` (lines 934-1029) |
| `void-request.json` | md | https://developers.kashier.io/docs/accept-payments/void - "Body structure" JSON block (raw/accept-payments__void.md lines 61-67) |
| `void-response.json` | oas | openapi.yaml - `paths./v3/orders/{orderId}.put.responses.200.content.application/json.examples.void.value` (lines 1030-1109) |
| `get-transaction-details-response.json` | oas | openapi.yaml - `paths./v2/aggregator/transactions/{transactionId}.get.responses.200.content.application/json.examples.transaction.value` (lines 608-659). The spec's own summary says it is "abridged from the docs example" |
| `search-orders-response.json` | md | https://developers.kashier.io/docs/accept-payments/order-reconciliation - "Response structure" JSON block (raw/accept-payments__order-reconciliation.md lines 72-487) |
| `search-orders-response.openapi.json` | oas | openapi.yaml - `paths./v3/payment/orders.get.responses.200.content.application/json.examples.captured.value` (lines 763-795) |
| `webhook-pay-success.json` | md | https://developers.kashier.io/docs/webhooks/payloads - "Event payload" JSON block (raw/webhooks__payloads.md lines 31-72). It has no `x-kashier-signature` value, so its signature cannot be checked |
| `webhook-signature-test-vector-data.json` | md | https://developers.kashier.io/docs/webhooks - "How the signature is computed, step by step", step 1 `data` object (raw/webhooks.md lines 68-91). The docs give the signed string `amount=1&channel=online%20%7C%20e-commerce&currency=EGP&kashierOrderId=9ad06b17-755b-4e21-9774-aff3e2726ac9&merchantOrderId=1653481557813&method=card&orderReference=TEST-ORD-38855&status=SUCCESS&transactionId=TX-249893963&transactionResponseCode=00`. With HMAC-SHA256 and key `11111`, the expected digest is `9610477b2255b2a8ef84fd89adfaa5f1305ff9c20324205851890f1ea03109f4` (re-computed locally with openssl and from this fixture; it matches) |
| `create-webhook-request.json` | md | https://developers.kashier.io/docs/webhooks/manage - "Create a webhook", the curl `--data` body (raw/webhooks__manage.md lines 137-147) |
| `error-invalid-merchant-id.json` | md | https://developers.kashier.io/docs/dashboard-api/error-responses - "Invalid merchant ID" envelope (raw/dashboard-api__error-responses.md lines 35-44) |
| `error-merchant-id-format-400.json` | md | same page, the `merchantId` *format* error (lines 50-52), HTTP 400 |
| `error-schema-validation-400.json` | md | same page, "Schema validation" (lines 85-89), HTTP 400 |
| `error-field-validation-400.json` | md | same page, "Field-level (body/query/param) validation" (lines 103-105), HTTP 400 |
| `error-duplicate-key-409.json` | md | same page, "Duplicate / conflicting records (409)" (lines 143-147) |

Not available as fixtures (no example in the docs or OpenAPI):
- A `get-session-payment` response in a final state (`PAID`, `FAILED`, …). Only the `PENDING` example exists.
- A `GET /v3/payment/sessions/{sessionId}` (no-credential read) 200 example. The schema is `PaymentSession`, the same as the create response.
- A refund **webhook** payload (`event: "refund"` / `"partial_refund"`). Only a `pay` example exists.
- A failed-payment (`status: "FAILURE"`) webhook payload.
- Any response body for the `ERR_ORD_02` duplicate-order rejection.


Note: em and en dashes in quoted Kashier text were replaced with a plain hyphen ("-") to follow this project's no-dash rule. Nothing else was changed.
