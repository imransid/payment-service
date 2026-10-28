# Payment Service

A standalone, multi-tenant payment service. Client apps (Go Style, Pick&Go, Yalla Night and others) take payments through one API, without knowing which payment gateway is used underneath. Kashier is the first gateway.

- Spec, decisions and open questions: [docs/SPEC.md](docs/SPEC.md)
- API docs: `http://localhost:8086/docs` when running locally (raw spec at `/docs-json`, versioned copy in [docs/openapi.json](docs/openapi.json))
- Postman collection: [postman/README.md](postman/README.md)

## Requirements

- Node 24 (`nvm use` reads `.nvmrc`)
- Docker Desktop (for Postgres)

## Run it locally

```bash
nvm use
npm ci
cp .env.example .env
docker compose up -d
npm run start:dev
```

Then open `http://localhost:8086/health` and `http://localhost:8086/docs`.

## Scripts

| Script | What it does |
|--------|--------------|
| `npm run start:dev` | Start with reload on file changes |
| `npm run build` | Compile to `dist/` (runs the Swagger CLI plugin) |
| `npm run start:prod` | Run the compiled build |
| `npm test` | Unit tests (`src/**/*.spec.ts`) |
| `npm run test:e2e` | End-to-end tests against the app in memory (`test/**/*.e2e-spec.ts`) |
| `npm run test:postman` | Run the Postman collection with Newman against a running local app |
| `npm run test:postman:ci` | Same, with a JUnit report in `reports/` |
| `npm run docs:export` | Write the OpenAPI spec to `docs/openapi.json` |
| `npm run lint` | Lint with oxlint |
| `npm run typecheck` | Type-check everything, including tests |
| `npm run format` | Format with Prettier |

## Docker

```bash
docker compose --profile app up --build
```

Builds the production image and runs it next to Postgres. Without `--profile app`, only Postgres starts.
