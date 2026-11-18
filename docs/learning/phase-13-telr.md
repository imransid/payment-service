# Phase 13: Telr adapter and provider switching

What this phase added (docs/payments/provider-switch-plan.md, steps 1 to 10):
- Safety-net tests that lock today's Kashier behavior and the "switching affects new payments only" rule.
- A slightly wider provider port: `ON_HOLD`, a webhook profile, `enforcesCheckoutExpiry`, `accountRef`, and optional `peekOrderReference` and `sanitizeWebhookPayload`.
- A shared contract suite every adapter runs (`payment-provider.contract.ts`).
- The Telr adapter: checkout, status check, Transaction Advice (webhook), refunds.
- "On hold" payments, and a late sweep in reconciliation for gateways that ignore our expiry.
- A deployment-wide kill switch, a routing preview, and a guard against moving a connection to another merchant account.

## How the facts were gathered

The docs at https://docs.telr.com were read as Markdown (append `.md` to a page URL; page index at https://docs.telr.com/llms.txt) on 2026-11-17 and 2026-11-18. No Telr API was called. `test/fixtures/telr/SOURCES.md` names the page for each fixture, and which values are placeholders.

## Every Telr field and value the adapter uses

All pages are under `https://docs.telr.com/reference/`.

| What | Value or field | Source |
|------|----------------|--------|
| Host | `https://secure.telr.com` (test and live; test mode is the `test` flag) | `payment-page` |
| Create and check | `POST /gateway/order.json`, JSON | `payment-page`, `check-status-1` |
| `method` | `"create"` or `"check"` | `payment-page`, `check-status-1` |
| `store` | the store ID, as a number | `payment-page` |
| `authkey` | the authentication key | `payment-page` |
| `framed` | `0` (full page) | `payment-page` |
| `order.cartid` | our attempt id (unique, max 63) | `payment-page` |
| `order.test` | `"1"` test, `"0"` live | `payment-page` |
| `order.amount` | major units as text, `"150.00"` (`Money.toMajorString`) | `payment-page` |
| `order.currency` | ISO code | `payment-page`, `supported-currencies` |
| `order.description` | our description, or `"Payment"`; max 63 | `payment-page` |
| `return.authorised`, `.declined`, `.cancelled` | all three: our return page, which asks Telr anyway | `payment-page` |
| Create answer | `order.ref` (our session id), `order.url` (checkout URL) | `payment-page` |
| Errors | HTTP 200 with `{ error: { message, note } }`, for example `E56:Duplicate transaction` | `payment-page`, `check-status-1` |
| Check request | `order.ref` | `check-status-1` |
| Check answer | `order.cartid`, `order.amount`, `order.currency`, `order.status.code` | `check-status-1` |
| Order status codes | 1 Pending, 2 Authorised (held), 3 Paid, 4 Payment Requested, -1 Expired, -2 Cancelled, -3 Declined, -4 Replaced | `authorisation-response-codes` |
| Transaction Advice | HTTP POST to the URL set in Merchant Admin ("Payment Page" or "Security", "Transaction advice"); reply 200; 3 tries, 5 s apart | `webhook` |
| `tran_check` | SHA1 of the secret and 14 fields joined with `:`; `tran_order` after `tran_firstref` when sent | `webhook` |
| Advice fields used | `tran_store`, `tran_type`, `tran_ref`, `tran_cartid`, `tran_status`, `tran_check` (plus the hashed ones) | `webhook` |
| `tran_status` | A authorised, H on hold, anything else not processed | `webhook`, `authorisation-response-codes` |
| Refunds | `POST /gateway/remote.xml`, XML `<remote><store/><key/><tran><type>refund</type><class>ecom</class><currency/><amount/><ref/><test/></tran></remote>` | `request-methods` |
| Refund `ref` | the original sale or capture transaction ref (from the advice) | `request-methods`, `transaction-types` |
| Refund answer | `<remote><auth><status/><code/><message/><tranref/>`; declines may come as `<Response><Error><Message/><Code/><Note/>` | `authorisation-response-1` |
| Currencies | AED, BHD, CAD, EGP, EUR, IDR, GBP, JOD, JPY, KHR, KWD, MYR, OMR, PHP, QAR, SAR, SGD, THB, USD, VND, INR | `supported-currencies` |

Not sent on purpose:
- `customer`: not in the create schema the docs list. Telr's page asks the customer.
- `trantype`: the accepted spelling is not confirmed; the store default (Sale) applies.
- `webhooks` (per order): Telr does not document what it posts there.
- `ivp_lang`: belongs to the old form API.

## Why it is built this way

- **One webhook URL per store.** Telr's Transaction Advice URL is set once per store, so the URL cannot name our connection. `POST /v1/webhooks/telr` reads `tran_cartid` without trusting it, finds our attempt, then verifies `tran_check` with that attempt's connection, and checks `tran_store` is that connection's store.
- **Form or JSON.** Telr does not state the advice's content type; its PHP sample reads a form. Form bodies are parsed for `/v1/webhooks/*` only; the rest of the API stays JSON only.
- **The advice never decides.** It only triggers a `check`, like Kashier's webhooks.
- **Refunds need the transaction ref**, which the `check` answer does not carry. It is recorded from the verified advice (only for a sale or capture, status A or H).
- **On hold (status 2 / H)** stays PENDING with `pendingReason: ON_HOLD`, sends `payment.on_hold` once, and is never expired. The merchant decides in Telr Merchant Admin; the next check applies it.
- **Late sweep.** Telr has no expiry field, so an order can be paid after our checkout expired. Reconciliation asks again every hour for 24 hours about attempts it expired, for gateways with `enforcesCheckoutExpiry: false`.
- **Errors with HTTP 200** are read from the body. An `error` object is not retryable; 5xx, 429 and timeouts are.
- **XML** is read with a small tag reader (first `<name>` element, any case) instead of a new dependency: the answers are flat and come from Telr over TLS.

## Still to confirm with a real test-mode run

1. The advice content type (form or JSON).
2. Whether `check` ever returns `order.transaction` (would make the advice optional for refunds).
3. What order status -4 "Replaced" means (treated as pending).
4. The amount format for 0-decimal (JPY) and 3-decimal (KWD, BHD, OMR, JOD) currencies.
5. How long `order.ref` stays valid (the late sweep stops after 24 hours).
6. The real XML refund answer, and which secret signs `tran_check`.
