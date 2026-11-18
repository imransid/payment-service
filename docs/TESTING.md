# Manual testing guide

Everything you can try by hand, one command at a time. Each step says what "good" looks like and what to check if it isn't.

Run the commands from the project folder, unless a step says otherwise. The curl steps use `jq` (built into macOS 15; elsewhere `brew install jq`).

**What you need:**
- Node 24 (`nvm use`);
- Docker Desktop;
- your Kashier **test mode** keys (dashboard, test mode: Secret Key, Payment API Key, Merchant ID `MID-...`);
- for section 15, your Telr **test** store's keys;
- a browser;
- optionally Postman and ngrok.

---

## 1. Start Docker and the database

```bash
open -a Docker
```
Starts Docker Desktop.
- **Good:** the whale icon in the menu bar stops animating.

```bash
docker compose up -d
```
Starts Postgres 18 in the background on `localhost:5434`.
- **Good:** `Container payment-service-postgres-1 Started` (or `Running`).
- **If it fails:**
  - "port is already allocated": another program uses 5434 (`lsof -i :5434`).
  - "Cannot connect to the Docker daemon": Docker Desktop isn't running yet.

```bash
docker compose ps
```
Shows the containers.
- **Good:** `payment-service-postgres-1` with status `running` (or `healthy`).

## 2. Settings

Skip the first command if you already have a `.env`.

```bash
cp .env.example .env
```
Creates your local settings file. It is never committed.

```bash
openssl rand -base64 36
```
Makes a random admin key. Paste it into `.env` as `ADMIN_KEY=...`.

```bash
openssl rand -base64 32
```
Makes the encryption master key. Paste it into `.env` as `ENCRYPTION_KEY=...`.

> **Never change `ENCRYPTION_KEY` afterwards.** Stored gateway credentials could no longer be read.

**Optional:** put your Kashier test keys into `.env` as `KASHIER_TEST_SECRET_KEY`, `KASHIER_TEST_API_KEY` and `KASHIER_TEST_MERCHANT_ID`. `npm run gate` passes them to Newman, and the live sandbox test uses them (step 13). Never put them in any other file.

## 3. Database tables

```bash
npm run db:migrate
```
Creates or updates the tables (`prisma migrate deploy`; it never deletes data).
- **Good:** "All migrations have been successfully applied" or "No pending migrations to apply".
- **If it fails:**
  - "Can't reach database server": go back to step 1.
  - Check `DATABASE_URL` in `.env` (port 5434).

## 4. Start the service

```bash
npm run start:dev
```
Starts the service with reload on changes. Keep this terminal open and use a second one for the next steps.
- **Good:** a log line `Listening on port 8086 (APP_ENV=local, docs on)`.
- **If it fails:** "Invalid environment variables" names the setting to fix (never its value).

```bash
curl -s http://localhost:8086/health | jq .
```
Liveness check.
- **Good:** `"status": "ok"`.

```bash
curl -s http://localhost:8086/health/ready | jq .
```
Readiness check (database reachable).
- **Good:** `"status": "ok"`.
- **If it fails:** a 503 means the database is down (step 1).

## 5. Swagger with the admin key

1. Open `http://localhost:8086/docs` in the browser.
2. Click **Authorize**. Paste your `ADMIN_KEY` into **admin-key**, then click Authorize and Close.
3. Open **Admin: Gateway Connections**, then `GET /v1/admin/providers`, then **Try it out** and **Execute**.

- **Good:** 200, listing `kashier` and `fake` with their credential fields.
- **If you get 401:** the key you pasted doesn't match `.env`. Restart the service after editing `.env`.

Every endpoint used below can also be run from Swagger. The curl commands are there so you can copy and paste.

## 6. A client app and its API key

```bash
export BASE=http://localhost:8086
```
The service address, for the next commands.

```bash
export ADMIN_KEY=$(grep '^ADMIN_KEY=' .env | cut -d= -f2-)
```
Reads your admin key from `.env` into this terminal.

```bash
mkdir -p /tmp/payment-manual && cd /tmp/payment-manual
```
A scratch folder for the saved answers (keeps the project folder clean). The rest of the curl steps run from here.

```bash
curl -s -X POST $BASE/v1/admin/client-apps -H "x-admin-key: $ADMIN_KEY" -H 'content-type: application/json' -d '{"name":"Manual test app","initialApiKeyMode":"test","returnOrigins":["https://example.com"]}' | tee app.json | jq .
```
Registers a client app, allowed to send customers back to `https://example.com`.
- **Good:** `clientApp.id`, and `apiKey.key` starting with `psk_test_`. This is the only time the full key is shown.

```bash
export APP_ID=$(jq -r .clientApp.id app.json); export API_KEY=$(jq -r .apiKey.key app.json)
```
Keeps the app id and its API key for the next steps.

```bash
curl -s $BASE/v1/client-app -H "x-api-key: $API_KEY" | jq .
```
"Who am I" with the client key.
- **Good:** your app's name, `mode: "test"`, and the headers `x-ratelimit-*` (add `-i` to see them).

## 7. Kashier test keys as a gateway connection

Put your real **test** keys in place of the three placeholders. They are only sent to the service, which encrypts them.

```bash
curl -s -X POST $BASE/v1/admin/client-apps/$APP_ID/gateway-connections -H "x-admin-key: $ADMIN_KEY" -H 'content-type: application/json' -d '{"provider":"kashier","mode":"test","label":"Kashier test","credentials":{"secretKey":"YOUR_SECRET_KEY","apiKey":"YOUR_PAYMENT_API_KEY","merchantId":"MID-YOUR-ID"}}' | tee conn.json | jq .
```
Adds the Kashier test connection.
- **Good:** 201 with `"credentialsConfigured": true`, and none of your keys in the answer.
- **If you get 422 `INVALID_CREDENTIALS`:** a field is missing or the Merchant ID isn't in the form `MID-...`.

```bash
export CONN_ID=$(jq -r .id conn.json)
```
Keeps the connection id (the webhook URL uses it).

## 8. A webhook URL for the app (test receiver)

```bash
curl -s -X PUT $BASE/v1/admin/client-apps/$APP_ID/webhook-endpoint -H "x-admin-key: $ADMIN_KEY" -H 'content-type: application/json' -d "{\"url\":\"$BASE/v1/testing/webhook-receiver/$APP_ID\"}" | jq .
```
Sends this app's payment events to the built-in test receiver, which checks signatures like a real client app.
- **Good:** `signingSecret` starting with `whsec_`, shown only this once.

## 9. A Kashier payment, paid with the test card

```bash
curl -s -X POST $BASE/v1/payments -H "x-api-key: $API_KEY" -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d "{\"externalOrderId\":\"manual-$(date +%s)\",\"amount\":10000,\"currency\":\"EGP\",\"customer\":{\"email\":\"you@example.com\",\"reference\":\"manual-1\"},\"description\":\"Manual test\",\"returnUrl\":\"https://example.com/orders/done\",\"provider\":\"kashier\"}" | tee pay.json | jq '{paymentId, status, checkoutUrl}'
```
Creates a payment of 100.00 EGP with a Kashier hosted checkout.
- **Good:** `status: "PENDING"`, and a `checkoutUrl` like `https://payments.kashier.io/session/...?mode=test`.
- **If you get 502 `PROVIDER_UNAVAILABLE`:** Kashier refused or didn't answer. The message says why (often wrong keys or Merchant ID). The payment is saved anyway; `POST /v1/payments/{id}/retry` tries again.

```bash
export PAYMENT_ID=$(jq -r .paymentId pay.json); open "$(jq -r .checkoutUrl pay.json)"
```
Keeps the payment id and opens the checkout in your browser.

**In the browser, pay with:**
- **Card:** `5123 4500 0000 0008`
- **Expiry:** `06/25`
- **CVV:** `100`
- **Name:** any

This card is 3-D Secure enrolled, so a test 3DS page may appear: confirm it.

- **Good:** after paying, the browser goes to `localhost:8086/v1/checkout/return/...`, then lands on `https://example.com/orders/done?paymentId=...&status=SUCCEEDED`. The example.com page itself is just a placeholder; look at the address bar.
- **If the card is refused as expired:** the Kashier docs list `06/25` as approved even though the date has passed. Note what happened. This is the open question "Does the Kashier test card with expiry 06/25 still give APPROVED?" in `docs/SPEC.md`.
- **If Kashier shows an error about the redirect URL:** it may not accept `http://localhost`. Use ngrok (step 11) and set `PUBLIC_BASE_URL` to the https address.

```bash
curl -s $BASE/v1/payments/$PAYMENT_ID -H "x-api-key: $API_KEY" | jq '{status, refundableAmount, attempts: [.attempts[] | {provider, status}]}'
```
The payment as your app sees it.
- **Good:** `status: "SUCCEEDED"`, `refundableAmount: 10000`.
- **If it is still `PENDING`:** Kashier's status may lag a few seconds. Run it again. The reconciliation job also checks pending payments older than 10 minutes, every 2 minutes.

```bash
curl -s "$BASE/v1/testing/webhook-receiver/events?paymentId=$PAYMENT_ID" -H "x-api-key: $API_KEY" | jq '.items[] | {type, signatureValid}'
```
What your app's webhook URL received. Webhooks go out within about 5 seconds.
- **Good:** `payment.succeeded` and `payment.created`, both with `signatureValid: true`.
- **If it's empty:** wait 5 seconds and run it again, then check `GET /v1/admin/webhook-events?clientAppId=...` in Swagger (Admin: Webhook Deliveries) for the status and `lastError`.

## 10. A failed payment, retry and cancel

```bash
curl -s -X POST $BASE/v1/payments -H "x-api-key: $API_KEY" -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d "{\"externalOrderId\":\"manual-fail-$(date +%s)\",\"amount\":5000,\"currency\":\"EGP\",\"customer\":{\"email\":\"you@example.com\",\"reference\":\"manual-2\"},\"returnUrl\":\"https://example.com/orders/done\",\"provider\":\"kashier\"}" | tee fail.json | jq '{paymentId, status}'
```
A second payment (50.00 EGP) to decline on purpose.

```bash
export FAIL_ID=$(jq -r .paymentId fail.json); open "$(jq -r .checkoutUrl fail.json)"
```
Opens its checkout.

**In the browser:**
1. Pay with the same card but expiry **`05/25`**. In Kashier test mode the expiry picks the result, and `05/25` means DECLINED.
2. Repeat until Kashier stops offering another try. Each session allows 3 failed tries (`maxFailureAttempts: 3`).

- **Good:**
  - the decline message on the Kashier page;
  - once the session has failed and Kashier sends you back, you land on `https://example.com/orders/done?...&status=FAILED`.
- **If Kashier doesn't send you back:** close the tab; the next command still shows what Kashier reports.

```bash
curl -s $BASE/v1/payments/$FAIL_ID -H "x-api-key: $API_KEY" | jq '{status, attempts: [.attempts[] | {status, failureCode}]}'
```
- **Good:** `status: "FAILED"`, one attempt FAILED.
- **If it is still `PENDING`:** you left the checkout before it failed. It becomes EXPIRED after the checkout expiry (60 minutes) plus 5 minutes.

```bash
curl -s -X POST $BASE/v1/payments/$FAIL_ID/retry -H "x-api-key: $API_KEY" -H 'content-type: application/json' -d '{"provider":"kashier"}' | jq '{status, checkoutUrl, attempts: (.attempts | length)}'
```
A new checkout for the same payment.
- **Good:** `status: "PENDING"`, a new `checkoutUrl`, `attempts: 2`.

```bash
curl -s -X POST $BASE/v1/payments/$FAIL_ID/cancel -H "x-api-key: $API_KEY" | jq '{status}'
```
The client app gives up on the payment.
- **Good:** `status: "CANCELLED"`.

```bash
curl -s -X POST $BASE/v1/payments/$FAIL_ID/cancel -H "x-api-key: $API_KEY" | jq .
```
Cancelling twice.
- **Good:** 409 with `error.code: "INVALID_STATUS_TRANSITION"`.

> If you now paid that cancelled checkout anyway, the payment would go to REQUIRES_REVIEW, never silently to SUCCEEDED.

## 11. Webhooks from Kashier

### 11a. Without ngrok: the Postman simulator

1. In Postman, import `postman/payment-service.postman_collection.json` and `postman/local.postman_environment.json`. Select the "Payment Service: local" environment.
2. In the environment, set these **Current values** (never the Initial values):
   - `adminKey`: your `ADMIN_KEY`;
   - `kashierPaymentApiKey`, `kashierSecretKey`, `kashierMerchantId`: your Kashier test keys;
   - `paymentProvider`: `kashier`.
3. Run folder **00 Setup (admin)**, then the request **01 Happy path, Create payment**.
4. Run folder **04 Webhook simulator**.

- **Good:**
  - "valid signature" returns 200;
  - "same webhook again" returns 409;
  - "broken signature" returns 401.

  The valid one makes the service ask Kashier for the real status. Since you didn't pay that checkout, the payment correctly stays PENDING.
- **If you get 401 on the valid one:** `kashierPaymentApiKey` isn't the Payment API Key of the connection created in 00 Setup.

### 11b. For real, with ngrok

```bash
ngrok http 8086
```
A public https address for your local service (run it in a third terminal).
- **Good:** a `Forwarding https://<something>.ngrok-free.app` line.

Then:
1. In `.env`, set `PUBLIC_BASE_URL=https://<something>.ngrok-free.app`.
2. Restart the service (Ctrl+C, then `npm run start:dev`).
3. Repeat step 9 (new payment, pay with `06/25`).

With an https base URL, every new Kashier session carries `serverWebhook` = `https://<something>.ngrok-free.app/v1/webhooks/kashier/<CONN_ID>`.

- **Good:**
  - in the ngrok inspector (`http://127.0.0.1:4040`), a `POST /v1/webhooks/kashier/...` answered **200**;
  - the payment is SUCCEEDED.
- **To see the stored event:** run `npm run db:studio` from the project folder, open the `ProviderWebhookEvent` model (table `provider_webhook_events`), and check that the newest row has status `PROCESSED` and `signatureValid` true.
- **If you get 401:** the connection's Payment API Key doesn't match the one Kashier signs with.
- **If you get 503:** the service couldn't confirm with Kashier's status API. Kashier will retry.

Afterwards, set `PUBLIC_BASE_URL` back to `http://localhost:8086` and restart.

## 12. Refunds

Use the paid payment from step 9 (`PAYMENT_ID`).

```bash
curl -s -X POST $BASE/v1/payments/$PAYMENT_ID/refunds -H "x-api-key: $API_KEY" -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d '{"amount":2500,"reason":"Manual partial refund"}' | jq '{status, refund: .refund | {amount, status, failureMessage}, payment: .payment | {status, refundedAmount, refundableAmount}}'
```
Refunds 25.00 EGP through Kashier (`PUT /v3/payment/refund/{orderId}`).
- **Good:**
  - `status: "SUCCEEDED"`;
  - payment `PARTIALLY_REFUNDED`, `refundedAmount: 2500`, `refundableAmount: 7500`.
- **If `status` is `FAILED`:** `refund.failureMessage` says why. "refund permission" means the Kashier key's role needs the refund permission (Kashier dashboard). Anything else is Kashier's own reason, and no money moved.
- **If `status` is `PENDING`:** Kashier didn't confirm (or didn't answer). The amount stays reserved. Check the order in the Kashier dashboard, then settle it in Swagger: Admin: Payments, `POST /v1/admin/payments/{paymentId}/refunds/{refundId}/resolve`.

```bash
curl -s -X POST $BASE/v1/payments/$PAYMENT_ID/refunds -H "x-api-key: $API_KEY" -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d '{"amount":999999}' | jq .error
```
Refunding more than is left.
- **Good:** 422 `REFUND_EXCEEDS_REFUNDABLE`.

```bash
curl -s -X POST $BASE/v1/payments/$PAYMENT_ID/refunds -H "x-api-key: $API_KEY" -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d '{"reason":"Refund the rest"}' | jq '{status, payment: .payment | {status, refundedAmount}}'
```
No amount: refunds everything still refundable.
- **Good:** `status: "SUCCEEDED"`, payment `REFUNDED`, `refundedAmount: 10000`.

**In the Kashier dashboard** (test mode), the order shows the refunds.

```bash
curl -s "$BASE/v1/testing/webhook-receiver/events?paymentId=$PAYMENT_ID&type=payment.refunded" -H "x-api-key: $API_KEY" | jq '.items | length'
```
- **Good:** `2` (one webhook per refund).

## 13. Automated checks

```bash
cd -
```
Back to the project folder (or `cd` to its full path if you changed folders in between).

```bash
npm run test:postman -- --env-var adminKey=$ADMIN_KEY
```
Runs the whole Postman collection with Newman against the running service (fake gateway; no browser needed).
- **Good:** the summary table shows `failed 0` for requests and assertions (around 98 requests and 290 assertions; the count varies a little, because two requests wait for webhooks).
- **If it fails:** the failing request and assertion are printed above the table. A 401 everywhere means `adminKey` doesn't match `.env`.

```bash
npm run test:e2e -- test/kashier-live.e2e-spec.ts
```
Optional live check: creates one real Kashier test session with the `KASHIER_TEST_*` keys from `.env` and reads it back. It never pays.
- **Good:** `1 passed`.
- **Skipped:** the three keys aren't in `.env`.

```bash
npm run gate
```
Everything, the same way every phase was checked:
1. typecheck;
2. lint;
3. unit tests;
4. e2e tests;
5. docs export;
6. built app plus Newman;
7. dash check.

Stop `npm run start:dev` first (the gate starts its own copy on port 8086).
- **Good:** `=== Gate passed`.

## 14. Admin views worth a look (Swagger)

- **Admin: Payments:**
  - `GET /v1/admin/payments?status=REQUIRES_REVIEW`: payments waiting for a decision;
  - `?hasPendingRefund=true`: unconfirmed refunds.
- **Admin: Webhook Deliveries:**
  - every webhook sent, its tries and answers;
  - `POST .../resend` sends one again.
- **Admin: Audit Log:** every admin action, with before and after (secrets masked).

## 15. Telr (test mode)

**What you need:** from Telr Merchant Admin, your **test** store's Store ID, the Hosted Payment Page authentication key, and the Transaction Advice secret. Never your portal login. For refunds also the Remote API key, which Telr support enables (it needs a fixed outbound IP).

**Quick check, no browser:** put the values in `.env` (`TELR_TEST_STORE_ID`, `TELR_TEST_AUTH_KEY`, `TELR_TEST_ADVICE_SECRET`), then:

```bash
npx vitest run --config ./vitest.config.e2e.ts test/telr-live.e2e-spec.ts
```
Creates one real test order and reads it back. Pays nothing.
- **Good:** 1 test passed.
- **If it says "E..." from Telr:** the store ID or authentication key is wrong, or the store does not allow that currency (`TELR_TEST_CURRENCY`, default AED).

**The full flow, by hand:**

```bash
curl -s -X POST $BASE/v1/admin/client-apps/$APP_ID/gateway-connections -H "x-admin-key: $ADMIN_KEY" -H 'content-type: application/json' -d '{"provider":"telr","mode":"test","label":"Telr test","priority":5,"supportedCurrencies":["AED"],"credentials":{"storeId":"YOUR_STORE_ID","authKey":"YOUR_AUTH_KEY","adviceSecret":"YOUR_ADVICE_SECRET"}}' | tee telr-conn.json | jq .
```
Adds Telr ahead of Kashier for AED (priority 5).
- **Good:** 201, and `webhookUrl` ends in `/v1/webhooks/telr` (one URL for the whole store).

```bash
curl -s -X POST $BASE/v1/payments -H "x-api-key: $API_KEY" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' -d '{"externalOrderId":"telr-'$(date +%s)'","amount":1000,"currency":"AED","customer":{"email":"you@example.com","reference":"cust-1"},"returnUrl":"https://shop.example.com/done"}' | tee telr-pay.json | jq '{paymentId, status, checkoutUrl}'
```
Creates a 10.00 AED payment on Telr. Open `checkoutUrl` in the browser.

Telr test cards (docs.telr.com, test-cards; expiry: January of next year):

| Card | CVV | Result |
|---|---|---|
| `4000 0000 0000 0002` | `123` | approved: SUCCEEDED |
| `4000 0000 0000 0002` | `041` | insufficient funds: FAILED |
| `4000 0000 0000 0002` | `321` | declined: FAILED |
| `4000 0000 0000 0002` | `999` | **on hold**: PENDING with `pendingReason: ON_HOLD` |
| `4111 1111 1111 1111` | any | shows the 3D Secure page |

- **On hold:** `GET /v1/payments/<id>` shows `"pendingReason": "ON_HOLD"` and the app gets `payment.on_hold`. Accept or reject it in Telr Merchant Admin; the next reconciliation check (about every 10 minutes, `RECONCILE_RECHECK_MINUTES`) or a new advice makes it SUCCEEDED or FAILED. It is never expired while held.

**Transaction Advice (webhook), with ngrok:** start ngrok as in 11b, then in Telr Merchant Admin, menu "Payment Page" or "Security", option "Transaction advice", set the URL to `https://<something>.ngrok-free.app/v1/webhooks/telr`. Pay again.
- **Good:** the ngrok inspector shows `POST /v1/webhooks/telr` answered **200**; the stored event (`npm run db:studio`, `provider_webhook_events`) has no `bill_*` fields.
- **If you get 401:** the advice secret on the connection is not the one Telr signs with, or the advice is for another store.
- **Please note** the advice's `content-type` header in the ngrok inspector (Telr does not document it) and tell Claude.

**Refund** (only with a Remote API key): add it to the connection (same store, so this is allowed), then refund:

```bash
curl -s -X PATCH $BASE/v1/admin/client-apps/$APP_ID/gateway-connections/$(jq -r .id telr-conn.json) -H "x-admin-key: $ADMIN_KEY" -H 'content-type: application/json' -d '{"credentials":{"storeId":"YOUR_STORE_ID","authKey":"YOUR_AUTH_KEY","adviceSecret":"YOUR_ADVICE_SECRET","remoteKey":"YOUR_REMOTE_KEY"}}' | jq .id
curl -s -X POST $BASE/v1/payments/$(jq -r .paymentId telr-pay.json)/refunds -H "x-api-key: $API_KEY" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' -d '{"amount":500}' | jq '{status, refund}'
```
- **Good:** `SUCCEEDED`. A refund needs the transaction ref from the Transaction Advice: without the advice set up, it fails with a clear message and no money moves.

**Switching between Kashier and Telr:** see `docs/payments/switching-runbook.md`.

## Cleaning up

```bash
docker compose down
```
Stops Postgres. Your data stays in the Docker volume. Do not add `-v` unless you want to delete the dev database.
