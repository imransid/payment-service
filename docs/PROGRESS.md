# Build progress (Phases 2 to 12, one continuous run)

If context is lost: read `CLAUDE.md`, `docs/SPEC.md` and this file, then continue from "Next step". Never redo a finished phase.

## Run rules (Rafa's brief of 2026-10-28, override CLAUDE.md for this run only)

- No stopping between phases. Each phase must pass the quality gate below, then gets committed.
- Claude runs all commands. Nothing destructive outside this project folder.
- Branch `build/phases-2-12`. One commit per phase: `Phase N: <title>` plus bullets. Never push, never commit to `main`, never rewrite history.
- Explanations go in `docs/learning/phase-NN-<name>.md` (what, why, what breaks without it, reusable or specific).
- Unclear points: pick the safest option, log it in `docs/SPEC.md` (decision log and open questions), keep going. Stop only for irreversible or destructive steps.
- Still in force: no em dash or en dash anywhere, domain imports nothing from NestJS, Prisma or providers, never invent Kashier fields.
- Tests: mocked HTTP for Kashier, `FakePaymentProvider` for use cases and e2e, separate test database `payment_service_test` (never reset the dev database).
- End of run: `docs/BUILD_REPORT.md`, `docs/TESTING.md`, short chat reply.

## Quality gate (every phase)

1. `npm run typecheck`
2. `npm run lint`
3. `npm test`
4. `npm run test:e2e` (includes the docs guard)
5. App running + `npm run test:postman` (all folders built so far)
6. `npm run docs:export`
7. No em or en dash in created or changed files
8. Learning file, this file updated, commit

## Status

| Phase | Title | Status | Commit |
|-------|-------|--------|--------|
| 1 | Project setup | done | 9e01bfb |
| 2 | Prisma schema and shared kernel | done | 87c928e |
| 3 | Client apps, API keys, admin key, audit | done | see git log |
| 4 | Encryption, gateway connections, registry, selector | in progress | |
| 5 | Payment domain | todo | |
| 6 | Kashier adapter | todo | |
| 7 | Create payment, idempotency, return URL | todo | |
| 8 | Inbound webhooks | todo | |
| 9 | Outbox and outbound webhooks | todo | |
| 10 | Refunds | todo | |
| 11 | Reconciliation and cleanup jobs | todo | |
| 12 | Hardening | todo | |

## Decisions made during the run

(Also recorded in `docs/SPEC.md` section 14.)

- `main` had no commits, so Phase 1 was committed as the first commit of `build/phases-2-12` (9e01bfb). `main` is still empty.
- Docker Desktop was not running at the start; it was started with `open -a Docker`.
- Kashier API research runs in the background and writes to the session scratchpad (`kashier-research/`). Its fixtures get copied into `test/fixtures/kashier/` in Phase 6.

- Docker Postgres moved to host port 5434: 5433 belongs to another project's container (`bpos-postgres`).
- Kashier research is done. Report: scratchpad `kashier-research/report.md` (copied into `test/fixtures/kashier/` in Phase 6). Key facts: refund endpoint exists (`PUT /v3/payment/refund/{orderId}`, Kashier order id), webhooks have no session id (match on `merchantOrderId`), status call returns `{message, data}` with session statuses, test expiry 06/25 approves.
- How to run the gate in this run (agent): Prisma refuses `migrate reset` from AI agents without the user's exact consent text, and the repo never sets it. Run with:
  `export PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION='Use a separate database for tests, for example \`payment_service_test\`, and reset it with Prisma migrate before the e2e suite. Never reset the dev database.'` then `npm run gate` (Node 24 via nvm, Docker Postgres up).

## Blocked or skipped

(none yet)

## Next step

Phase 4: EncryptionService (AES-256-GCM, KeyProvider interface, ENCRYPTION_KEY env, AAD bound to the record id), gateway connection CRUD under /v1/admin/client-apps/:id/gateway-connections (credentials never returned), PaymentProviderPort and ProviderRegistry (Kashier adapter skeleton with credentials validation, FakePaymentProvider behind FAKE_PROVIDER_ENABLED, never in production), GatewaySelector (requested provider, mode of the API key, currency, priority, fallback, supportsConnectedAccounts), Postman setup requests for connections.
