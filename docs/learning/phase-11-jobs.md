# Phase 11: Reconciliation and cleanup jobs

What this phase added:
- **The reconciliation job.** It is the safety net when a webhook never arrives and the customer never comes back to the return page: it asks the gateway about old pending payments and applies the answer. It also expires checkouts that were never paid.
- **The cleanup job.** It keeps the tables that grow with traffic small: idempotency records, raw gateway webhooks, and finished outbound webhooks.

Both run on the `JobScheduler` from Phase 9 (no overlap, `JOBS_ENABLED` switch, clean shutdown). Both are plain classes with `runOnce()`, so tests (and a queue worker later) can run them directly.

## Reconciliation, step by step

1. **Claim.** Every `RECONCILE_INTERVAL_SECONDS` (120), take up to `RECONCILE_BATCH_SIZE` (50) attempts that are:
   - PENDING;
   - older than `RECONCILE_AFTER_MINUTES` (10), because younger ones are probably still being paid and their webhook will come;
   - not checked within `RECONCILE_RECHECK_MINUTES` (10).

   Never-checked attempts come first, then the oldest. One SQL statement claims them with `FOR UPDATE SKIP LOCKED` and stamps `lastCheckedAt`, the same pattern as the outbox. Two app instances never ask about the same attempt at the same time.
2. **Ask the gateway** through `PaymentStatusSync.syncAttempt`, the same code the webhooks and the return page use. The rules (amount check, late success, double charge, review) are therefore the same, whoever finds out first.
3. **Expire.** The attempt is marked EXPIRED (code `CHECKOUT_EXPIRED`) if it is still PENDING after the check, and its checkout expired more than 5 minutes ago. An attempt that never reached a gateway counts too. The 5 minutes of grace cover a customer who pressed Pay right at the expiry time.
4. **If the gateway can't be asked,** nothing is expired. The attempt is tried again after the recheck interval. Expiring blind could hide a real payment. Even then, a late success would still be applied (EXPIRED to SUCCEEDED is allowed), but it's better not to guess.

## Cleanup, step by step

Every `CLEANUP_INTERVAL_MINUTES` (60):

| Rows | Deleted when older than | Why that long |
|---|---|---|
| Idempotency records | `IDEMPOTENCY_RETENTION_HOURS` (24) | Client apps retry within minutes. After a day, a reused key starts a new request. Stripe uses the same window. |
| Raw gateway webhooks (`provider_webhook_events`) | `WEBHOOK_EVENT_RETENTION_DAYS` (90) | Long enough to investigate a dispute. The payment keeps its own state, so nothing depends on the raw rows. |
| DELIVERED and SKIPPED outbound webhooks (and their delivery records) | `OUTBOX_RETENTION_DAYS` (30) | Debugging recent deliveries. FAILED ones are kept, so an admin can still resend them. |

**Never deleted:** payments, attempts, refunds and the audit log. They are business records.

## Files

### `src/modules/reconciliation/application/reconciliation.repository.ts`
- **What:** the port, with `claimAttemptsToCheck({ now, createdBefore, checkedBefore, limit })`, which returns attempt ids.

### `src/modules/reconciliation/application/reconciliation.job.ts`
- **What:** `runOnce()`: claim, sync, expire, then a summary (`claimed`, `updated`, `expired`, `unchanged`, `errors`).
- **Why this way:**
  - **No gateway code here.** All of it goes through `PaymentStatusSync`, so it works for any gateway.
  - **An error on one attempt is logged** and the run goes on.
- **Without it:** a payment whose webhook got lost (Kashier down, our server down, wrong URL) would stay PENDING forever, even though the customer paid.
- **Reusable:** yes.

### `src/modules/reconciliation/infrastructure/prisma-reconciliation.repository.ts`
- **What:** the raw SQL claim (Prisma has no `SKIP LOCKED`).
- **Dates:** passed as ISO text and converted with `AT TIME ZONE 'UTC'`, like the outbox claim.
- **Note:** writing `lastCheckedAt` directly does not touch the payment's `version`, so it can't clash with a webhook saving the payment at the same moment.

### `src/modules/reconciliation/infrastructure/reconciliation.schedule.ts` and `reconciliation.module.ts`
- **What:** schedules the job, and imports `PaymentsModule` for `PaymentStatusSync`.

### `src/modules/cleanup/*`
- **What:** `CleanupRepository` (port), `CleanupJob`, `PrismaCleanupRepository`, `CleanupSchedule` and `CleanupModule`.
- **Why a separate module:** cleanup reads tables of several modules (idempotency, provider webhooks, notifications). It is housekeeping, not business logic, so it lives on its own instead of inside one of them.

### Config
- **New settings** in `env.validation.ts`, `app-config.ts` (`reconciliation` and `cleanup` getters), `.env.example` and `vitest.config.e2e.ts`: `RECONCILE_*`, `CLEANUP_INTERVAL_MINUTES`, `IDEMPOTENCY_RETENTION_HOURS`, `WEBHOOK_EVENT_RETENTION_DAYS` and `OUTBOX_RETENTION_DAYS`.
- **Batch size in e2e:** 500, because other test files leave pending attempts behind.

### `test/utils/test-clock.ts`
- **What:** real time plus an offset the test moves forward. It replaces the `CLOCK` provider, so payments, the fake gateway and the jobs all see "an hour later" without waiting.
- **Why this works:** everything that depends on time asks the `Clock` (Phase 2 rule), never `new Date()`.

## Tests

**Unit tests (fake clock):**
- `reconciliation.job.spec.ts`:
  - claim cutoffs;
  - gateway news applied;
  - an open checkout left alone;
  - grace respected (4 minutes after expiry: no change; 5 minutes: expired);
  - a gateway error never expires and doesn't stop the run;
  - an empty run.
- `cleanup.job.spec.ts`: each retention gives the right cutoff, and the counts are reported.

**E2E (`test/jobs.e2e-spec.ts`)** runs on the real database, with a test clock and the fake Kashier:
- paid but never returned, so it is found and marked SUCCEEDED;
- young attempts are left alone;
- the recheck interval is respected;
- Kashier still pending after expiry, so the payment becomes EXPIRED with `CHECKOUT_EXPIRED`;
- Kashier down, so nothing is expired; once it is back, the payment expires;
- a late PAID after expiry, so it is marked SUCCEEDED;
- cleanup deletes only old rows and keeps FAILED webhooks.
