# Telr fixtures

Built from the examples and field lists on docs.telr.com (read 2026-11-17 and 2026-11-18).
Field names and nesting follow the docs exactly. Where the docs show only the shape, the values
are placeholders (the trace numbers, the order ref "OrderRef", the amounts).

| File | Source page | Notes |
|---|---|---|
| `create-response.json` | `reference/payment-page` | The documented success answer, verbatim. |
| `create-error-duplicate.json` | `reference/payment-page` | The documented error, verbatim. Sent with HTTP 200. |
| `check-response.json` | `reference/check-status-1` | Documented order fields; values are placeholders. `status.code` 1 = Pending. No `order.transaction` (only invoices have one). |
| `check-error.json` | `reference/check-status-1` | The documented error message and note. |
| `refund-response-authorised.xml` | `reference/authorisation-response-1` | `remote > auth` and `remote > payment`, lower case. Values are placeholders. |
| `refund-response-declined.xml` | `reference/authorisation-response-1` | The "Sample decline response" shape (PascalCase `Response > Error`). The `Details` block is left out. |

The Transaction Advice has no example body in the docs. Tests build it from the documented field
list and sign it with the documented `tran_check` formula (`reference/webhook`).

Still to confirm with a real test-mode run (see docs/payments/provider-switch-plan.md):
the advice content type, whether `check` ever returns `order.transaction`, the meaning of order
status -4, the amount format for 0- and 3-decimal currencies, and the XML refund answer.
