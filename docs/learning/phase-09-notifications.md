# Phase 9: Outbox and outbound webhooks

What this phase added:
- **Webhook URL per client app:** set, get, rotate secret, remove (admin). The signing secret is stored encrypted and shown only once.
- **Outbox relay:** a background job that sends every payment event to the client app as a signed webhook, retries with backoff and gives up after N tries.
- **Admin API:** list events and deliveries, see one event with all its deliveries, resend one now.
- **Test webhook receiver:** a pretend client app (local only) that checks signatures, so Postman and you can see deliveries arrive.
- **A shared job scheduler** that Phase 11 (reconciliation, cleanup) reuses.

## The flow

1. **Write.** A payment changes, and its events go into `outbox_events` in the same transaction (Phase 5). So no event is lost if the app crashes, and none is sent for a change that rolled back. That is the "transactional outbox" pattern.
2. **Claim.** Every `OUTBOX_INTERVAL_SECONDS` (5), the relay claims up to `OUTBOX_BATCH_SIZE` (20) due PENDING events, in one SQL statement:
   - `FOR UPDATE SKIP LOCKED`: two relays (two app instances) never take the same row;
   - a **lease**: `nextAttemptAt` moves to "now + the slowest possible run", so nobody else picks the event while it is being sent. If the app crashes mid-send, the lease runs out and the event is tried again.
3. **Send.** For each event:
   - no webhook URL, or a paused one: mark it SKIPPED (an admin can resend it later);
   - otherwise POST `{ id, type, createdAt, data }` with three headers:
     - `x-payment-signature: v1=<hex>`, the HMAC-SHA256 of `${timestamp}.${body}` with the app's secret;
     - `x-payment-timestamp`;
     - `x-payment-event-id`.
4. **Record.** Every HTTP call becomes a `webhook_deliveries` row: status, the first 1000 characters of the answer, error, duration.
5. **Decide.**
   - Only a 2xx counts as success, and the event becomes DELIVERED.
   - Anything else (3xx, 4xx, 5xx, timeout) schedules a retry after 30 s, 1 min, 2 min, 4 min and so on, doubling up to 1 hour.
   - After `OUTBOX_MAX_ATTEMPTS` (12 tries, about 5.5 hours) the event becomes FAILED, which you can see in the admin API.

### How a client app checks a webhook
1. Take the raw body exactly as received (before any JSON parsing).
2. Compute `"v1=" + hex(HMAC-SHA256(secret, timestamp + "." + rawBody))` and compare it in constant time with `x-payment-signature`.
3. Reject the webhook if `x-payment-timestamp` is more than 5 minutes away from now. This blocks replays: an attacker who captured an old webhook cannot send it again later, because changing the timestamp breaks the signature.
4. Ignore an `id` you have already handled. The same event keeps the same id on every retry and resend.
5. Events can arrive out of order (retries), so treat a webhook as "something changed" and read `data.status`, or `GET /v1/payments/{id}`.

`verifyWebhookSignature` in `webhook-signature.ts` is exactly this check, and the test receiver uses it.

## Files

### `src/modules/client-apps/domain/webhook-url.ts`
- **What:** checks a webhook URL. It must be https with no user or password in it. Plain http is allowed only for localhost, and only when running locally.
- **Why this way:** a pure function in the domain, tested on its own.
- **Without it:** webhooks (which carry payment data) could go over plain http, or embed credentials in logs.
- **Reusable:** yes.

### `src/modules/client-apps/application/webhook-endpoint-reader.ts`
- **What:**
  - `get` returns the settings, never the secret (admin API).
  - `getForDelivery` returns the URL plus the decrypted secret, for the relay and the test receiver.
  - `webhookSecretAad` returns `client-webhook-endpoint:<clientAppId>`, which ties each ciphertext to its app.
- **Why this way:** only one place decrypts, and the notifications module reads it through this exported class instead of touching client-apps tables.
- **Without the aad:** someone with database access could copy app A's encrypted secret into app B's row and it would still decrypt.

### `.../use-cases/set-webhook-endpoint`, `rotate-webhook-secret`, `remove-webhook-endpoint`
- **What:** the admin actions, each with an audit entry in the same transaction.
- **Secret:** `whsec_` plus 32 random bytes. It is returned only on create and on rotate.
- **Why "shown once":** the same rule as API keys. The service can't show it again by mistake, and a leaked admin response from later is harmless.

### `src/modules/client-apps/interface/admin-webhook-endpoint.controller.ts`
- **What:** `PUT`, `GET` and `DELETE /v1/admin/client-apps/:id/webhook-endpoint`, and `POST .../rotate-secret`.

### `src/shared/application/secret-cipher.ts`
- **What:** a port (`encrypt`, `decrypt`), implemented by `EncryptionService`.
- **Why:** application code (the use cases) must not import infrastructure classes directly. The port keeps the dependency direction clean.

### `src/modules/notifications/application/webhook-signature.ts`
- **What:** `signWebhook` and `verifyWebhookSignature`, plus the header names.
- **Why this way:** one file defines the format for both sides (sender and checker), so they can't drift apart.
- **Reusable:** yes. This is the same scheme Stripe-style webhooks use.

### `src/modules/notifications/application/outbox.repository.ts`
- **What:** the port for `outbox_events` and `webhook_deliveries`.
- **Note:** `scheduleRetry`, `markFailed` and `markSkipped` only change a row that is still PENDING. So a manual resend that already delivered the event can't be undone by a slow automatic try finishing later.

### `src/modules/notifications/application/retry-schedule.ts`
- **What:** `retryDelaySeconds(attempts)`: 30 s, doubling, capped at 1 hour.
- **Why:** a pure function, so the tests list every step.

### `src/modules/notifications/application/webhook-sender.ts`
- **What:** the `WebhookSender` port and `toWebhookBody`. The body is `{ id, type, createdAt, data }`, and `data` is the payment snapshot written with the event.

### `src/modules/notifications/application/outbox-relay.ts`
- **What:** the job. `runOnce()` claims, sends, records and decides, then returns a summary.
- **Why this way:**
  - **It is only a class with one method.** The scheduler, a test or a future queue worker (BullMQ) decides when it runs.
  - **No database transaction is open during the HTTP call.** A slow client app would otherwise hold a connection and block others.
  - **An unexpected error on one event doesn't stop the others.** That event keeps its lease and is tried again later.
- **Without it:** client apps would have to poll for every status change.

### `src/modules/notifications/application/use-cases/resend-webhook-event.use-case.ts`
- **What:** sends one event again now, whatever its status, and audits it.
  - A success marks it DELIVERED.
  - A failure changes nothing, but the delivery is still recorded.
  - With no URL, the answer is 409 `NO_WEBHOOK_ENDPOINT`; with a paused URL, 409 `WEBHOOK_ENDPOINT_DISABLED`.

### `src/modules/notifications/infrastructure/prisma-outbox.repository.ts`
- **What:** the Prisma version. `claimDue` is a single raw SQL `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING id`.
- **Why raw SQL:** Prisma has no `SKIP LOCKED`.
- **About dates:** they are passed as ISO text with `Z` and converted with `AT TIME ZONE 'UTC'`. The columns hold UTC without a time zone, so this is right whatever the database session's time zone is.
- **Reusable:** yes. The pattern (a lease plus SKIP LOCKED) works for any "many workers, one queue table" job.

### `src/modules/notifications/infrastructure/http-webhook-sender.ts`
- **What:** signs and POSTs one webhook with `HttpClient`.
- **Why these choices:**
  - **No redirects.** A 3xx is a failure, so a URL that moves can't silently send payment events to another host.
  - **The timeout comes from `WEBHOOK_TIMEOUT_MS`.**
  - **No retries here.** It's a POST, and the relay owns retries.

### `src/shared/infrastructure/jobs/job-scheduler.ts`
- **What:** `schedule({ name, intervalSeconds, run })` on top of `@nestjs/schedule`'s `SchedulerRegistry`.
- **Rules:**
  - It does nothing when `JOBS_ENABLED=false`.
  - It never overlaps a job with itself.
  - It logs failures and keeps going.
  - On shutdown it stops the timers and waits for running jobs.
- **Why `@nestjs/schedule`, but not its `@Interval` decorator:** the interval comes from config at runtime, and the decorator only takes a constant.
- **Reusable:** yes. Phase 11 schedules reconciliation and cleanup with it.

### `src/modules/notifications/infrastructure/outbox-relay.job.ts`
- **What:** registers the relay with the scheduler once the app has started.

### `src/modules/notifications/interface/admin-webhook-deliveries.controller.ts` (and DTOs, mapper)
- **What:**
  - `GET /v1/admin/webhook-events` (filters: client app, status, payment, type);
  - `GET /v1/admin/webhook-events/:id` (with deliveries);
  - `POST /v1/admin/webhook-events/:id/resend`;
  - `GET /v1/admin/webhook-deliveries`.

### `src/modules/notifications/testing/*` (test webhook receiver)
- **What:**
  - `POST /v1/testing/webhook-receiver/:clientAppId` (public): checks the signature like a real client app (401 when it is wrong or too old) and remembers the webhook in memory. `?respondWith=500` makes it fail on purpose, so you can watch retries.
  - `GET /v1/testing/webhook-receiver/events` (x-api-key): lists what your app received.
- **Why:** Postman and `docs/TESTING.md` can show a delivery end to end without ngrok or a second app.
- **Safety:** it is loaded only when `FAKE_PROVIDER_ENABLED=true` (the same switch as the fake gateway, which production refuses).
- **Specific:** to local testing.

## Changes to existing files

- **`prisma.service.ts`:** disconnects in `onApplicationShutdown` instead of `onModuleDestroy`. Nest runs all `onModuleDestroy` hooks of a module at the same time, so the database could close while a job was still writing. The shutdown hook comes later.
- **`main.ts`:** Phase 9 added `app.enableShutdownHooks()` here. Phase 12 found that `configureApp` already calls it, so the duplicate was removed (correction noted in phase-12-hardening.md). Shutdown hooks matter because without them SIGTERM (for example `docker stop`) skips every shutdown hook.
- **`core.module.ts`:** now also imports `ScheduleModule.forRoot()` and provides `JobScheduler`. Encryption and `HttpClient` moved here from the gateways module, because client-apps and notifications need them too.
- **`http-client.ts`:**
  - `body` sends a string exactly as given, because the signed bytes must be the sent bytes;
  - `followRedirects: false`.
- **`env.validation.ts` and `.env.example`:** `JOBS_ENABLED`, `OUTBOX_INTERVAL_SECONDS`, `OUTBOX_BATCH_SIZE`, `OUTBOX_MAX_ATTEMPTS` (12) and `WEBHOOK_TIMEOUT_MS`.
- **`vitest.config.e2e.ts`:** sets these, plus `CHECKOUT_TTL_MINUTES`, which was missing. The file promises to set every variable the app reads, so a developer's `.env` can't change test results.
- **`domain-error-status.ts`:** `NO_WEBHOOK_ENDPOINT` and `WEBHOOK_ENDPOINT_DISABLED` map to 409.
- **`api-tags.ts`:** adds "Testing: Webhook Receiver".
- **`test/docs.e2e-spec.ts`:** `receiveTestWebhook` is public (our relay calls it, and it is checked by signature instead).

## Tests

**Unit tests:**
- `outbox-relay.spec.ts` (in-memory outbox, fake clock):
  - delivery and body shape;
  - not due yet;
  - 30 s then 60 s backoff;
  - FAILED after the last try;
  - SKIPPED with no URL or a paused one;
  - batch size and lease length;
  - an error on one event doesn't stop the rest;
  - a late failure doesn't undo a resend.
- `http-webhook-sender.spec.ts`: the signature verifies, the body is sent exactly, no retry on 5xx, a redirect is a failure, timeouts, the answer is cut to 1000 characters.
- `job-scheduler.spec.ts`: interval, disabled, no overlap, failures logged, clean shutdown.
- `retry-schedule.spec.ts`, `webhook-signature.spec.ts`, `webhook-url.spec.ts`.

**E2E (`test/notifications.e2e-spec.ts`)** runs against the real test database:
- endpoint admin (secret shown once, stored encrypted, never in the audit log, rotation makes the old secret fail);
- signed delivery of both payment events;
- failing endpoint, then 30 s retry, then FAILED, then manual resend and audit;
- SKIPPED and the 409s;
- three relays at once never send an event twice (the `SKIP LOCKED` check);
- the test receiver (valid, wrong secret, replayed timestamp, unsigned, respondWith, tenant isolation).

**Postman:**
- Setup now sets, reads and rotates the webhook URL.
- Happy path waits for the `payment.succeeded` webhook at the test receiver (repeating the request up to 20 times), then checks the admin view and resends it.
- Security checks that app B can't see app A's received webhooks, and that an unsigned webhook gets 401.
