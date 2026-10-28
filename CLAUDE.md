# Payment Service

Multi-tenant, provider-agnostic payment service. Kashier is the first gateway.
Full spec, decision log and open questions: [docs/SPEC.md](docs/SPEC.md). Read it before starting any phase.

## Working rules

1. Build in the phases from docs/SPEC.md section 12. Finish one phase, explain how to verify it, then stop and wait for Rafa's explicit "ok" before starting the next one.
2. For every file you create, explain: what it does, why it is written this way, what would break without it, and whether it is a reusable pattern or specific to this case.
3. Keep explanations short and in plain everyday English.
4. Never use the em dash character anywhere: code, comments, docs, commit messages or replies. Use commas, colons, parentheses or separate sentences.
5. If something in the spec is unclear or looks wrong, ask before guessing.
6. Do not invent provider API fields. If unsure about a Kashier field or endpoint, say so and ask Rafa to check https://developers.kashier.io (add `.md` to any page URL to read it as Markdown; the OpenAPI spec is at https://developers.kashier.io/openapi.yaml).
7. From Phase 3 on, every new endpoint is fully documented in Swagger and gets Postman requests with test scripts in the same phase.

## Terminal commands

- Claude runs commands, but first shows each one with a one-line explanation.
- For commands worth learning (for example `nest new`, `docker compose up`, `prisma migrate`), Claude stops and lets Rafa type them.

## Git

- Claude never commits. At the end of each phase, Claude suggests a commit message and Rafa commits.

## Stack decisions (details and reasons in docs/SPEC.md section 14)

- NestJS 12 with ES modules: relative imports end in `.js`.
- TypeScript 6.0 (not 7), Node 24 LTS (see `.nvmrc`).
- Vitest for tests, oxlint for linting.
- Prisma 7.10.1 with PostgreSQL 18. Docker Postgres listens on host port 5434 (5433 is used by another project on this machine).
- App port 8086.

## Project commands

- Run with Node 24: in a non-interactive shell, prefix commands with `source ~/.nvm/nvm.sh && nvm use >/dev/null &&`.
- `npm test` (unit), `npm run test:e2e`, `npm run typecheck`, `npm run lint`, `npm run build`.
- `npm run docs:export` after any API change, so `docs/openapi.json` stays current.
- `npm run test:postman` needs the app running (`npm run start:dev`).

## Conventions

- Every endpoint: `@ApiTags(ApiTag.X)`, `@ApiOperation({ operationId, summary, description })`, a success response DTO, `@ApiStandardErrors(...)`, and `@ApiSecurity` unless public. `test/docs.e2e-spec.ts` enforces this.
- Errors: throw `ApiException(status, CODE, message, details?)`. Never return raw error messages.
- Config: inject `AppConfig`, never `ConfigService` or `process.env`. New env vars go in `src/config/env.validation.ts` and `.env.example`.

## Architecture rule

Dependency direction: interface -> application -> domain. Infrastructure implements ports from domain and application.
The domain layer imports nothing from NestJS, Prisma, HTTP libraries or any provider.
