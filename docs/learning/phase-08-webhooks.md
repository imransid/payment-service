# Phase 8: Inbound webhooks

What this phase added:
- `POST /v1/webhooks/:provider/:connectionId`, where gateways report payments.
- Kashier signature verification, which reproduces the docs' test vector.
- A raw event log, deduplication, the 200 and 409 behaviour, and a second check with the gateway before anything changes.
- The Postman webhook simulator.

## The flow

1. **Store first.** Every delivery is saved in `provider_webhook_events` with status RECEIVED, card numbers masked, even before the signature is checked.
2. **Which credentials.** The connection id in the URL picks them. An unknown connection, or a provider name that doesn't match it, gets 404.
3. **Signature.** For Kashier, the `x-kashier-signature` header is checked:
   - sort `data.signatureKeys`;
   - URL-encode only the values, strictly (space becomes `%20`, `|` becomes `%7C`, and `! ' ( ) *` are encoded too);
   - join as `key=value&...`;
   - HMAC-SHA256 with the Payment API Key, compared in constant time.

   An invalid signature gets 401. The event is marked REJECTED and a warning is logged, without the body or any secret.
4. **Parse.** The outcome comes from `data.status` only (SUCCESS, FAILURE, PENDING). The docs warn that failed operations reuse the same event name. The dedupe key is `kashier:<transactionId>:<status>`, the same thing Kashier keys on.
5. **Already handled?** Then 409, which Kashier treats as acknowledged.
6. **Match.** Our attempt is found by `data.merchantOrderId`, which is our order reference (the attempt id). It must belong to the same connection. If nothing matches, the event is acknowledged (200) and marked IGNORED.
7. **Second check.** `PaymentStatusSync.syncAttempt` asks Kashier's status API, and only that answer is applied: amount check, late success, review and so on. The webhook only triggers the check.
8. **Answer.** 200 with an empty body. If Kashier's API cannot be reached, the event is marked FAILED and we answer 503. Kashier then retries later, and the retry is processed normally, because a failed event never claims the dedupe key.

### Why the dedupe key is claimed only at the end

If the key were claimed at the start (or before checking the signature):
- a forged event with a real transaction id could block the real one forever;
- a delivery that failed halfway would turn every retry into a "duplicate".

The key is set only when an event was verified and fully handled (PROCESSED or IGNORED). The unique index still guarantees that only one of two simultaneous deliveries wins.

## Files

### `src/modules/gateways/providers/kashier/kashier-webhook.ts`
- **What:** `strictEncode`, `kashierSignaturePayload`, `kashierSignature`, `verifyKashierSignature` and `parseKashierWebhook`.
- **Why this way:** small pure functions, so the documented test vector can be checked piece by piece: the exact signed string first, then the digest.
- **Without it:** anyone could post fake "payment succeeded" news.
- **Specific:** to Kashier.

### `src/modules/gateways/providers/kashier/kashier.provider.ts`
- **What changed:**
  - `verifyWebhook` and `parseWebhook` now use the functions above.
  - The status call now has an 8 second timeout and 1 retry. A webhook waits for it, and Kashier gives up after 30 seconds.

### `src/modules/provider-webhooks/application/handle-provider-webhook.use-case.ts`
- **What:** the steps above.
- **Why this way:** gateway-agnostic. It only uses `PaymentProviderPort`, so a new gateway gets webhooks for free, once its adapter implements `verifyWebhook` and `parseWebhook`.
- **Reusable:** yes.

### `src/modules/provider-webhooks/application/provider-webhook-event.repository.ts` and its Prisma implementation
- **What:** record, reject, handle (claims the dedupe key) and fail.
- **Why this way:** uses `PrismaService` directly, not the request transaction, so the raw log survives even when processing fails.

### `src/modules/provider-webhooks/interface/provider-webhooks.controller.ts`
- **What:** a public route. It reads `req.rawBody` (kept since Phase 1 for exactly this) and the headers.
- **Why this way:** a duplicate answers 409 with our standard error body. Kashier ignores bodies, and the docs guard keeps every error documented the same way.

### `test/utils/fake-kashier.ts`
- **What:** a stand-in for Kashier's two documented endpoints, used through `createTestApp({ configure })` to replace the HTTP client's `fetch`.
- **Why this way:** the real adapter, signature check and status mapping run end to end in the e2e tests, with no network.

### Postman "04 Webhook simulator"
- **What:** a pre-request script builds a Kashier-style webhook and signs it exactly like Kashier does (CryptoJS HMAC-SHA256 with `kashierPaymentApiKey`). It sends:
  - a valid webhook (200, empty body);
  - the same one again (409);
  - one with a broken signature (401).
- **Which order it targets:** if "01 Happy path" ran with `paymentProvider = kashier`, the real attempt; otherwise an unknown order, which is acknowledged and ignored.

## Fixes made in this phase (and why)

- **Postman:** the first version of the simulator declared `const data`. In Postman's sandbox, `data` is a built-in global (iteration data), so the script failed with "Identifier 'data' has already been declared". It is now called `fields`.
- **Test helper:** transaction ids used `Date.now()`, so two webhooks built in the same millisecond could share a dedupe key by accident. They are UUIDs now.

## Tests

- **Unit (`kashier-webhook.spec.ts`):**
  - the documented signed string and the documented digest (`9610477b...09f4` with key `11111`);
  - acceptance with upper-case hex and shuffled keys;
  - rejection of a changed amount, status or order, the wrong key (the secret key instead of the Payment API Key), and missing or malformed headers or keys;
  - strict encoding;
  - parsing the documented pay webhook, the outcome taken from `data.status` and not the event name, refund events, and a missing transaction id.
- **E2E (`test/webhooks.e2e-spec.ts`, real adapter, fake Kashier API):**
  - success with an empty 200;
  - duplicate (409);
  - bad signature (401, stored as REJECTED, payment unchanged);
  - webhook says success but the API says pending (stays PENDING);
  - a different amount at Kashier (REQUIRES_REVIEW);
  - decline (FAILED);
  - Kashier down (503), then the retry is processed;
  - unknown order, and an attempt of another connection (acknowledged, nothing changes);
  - unknown connection or provider mismatch (404).
