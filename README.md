# Payment Service

A standalone, multi-tenant payment service. Client apps (Go Style, Pick&Go, Yalla Night and others) take payments through one API, without knowing which payment gateway is used underneath. Kashier is the first gateway.

- **Try it by hand, step by step:** [docs/TESTING.md](docs/TESTING.md)
- Spec, decisions and open questions: [docs/SPEC.md](docs/SPEC.md)
- What was built, phase by phase: [docs/BUILD_REPORT.md](docs/BUILD_REPORT.md)
- API docs: `http://localhost:8086/docs` when running locally (raw spec at `/docs-json`, versioned copy in [docs/openapi.json](docs/openapi.json))
- Postman collection: [postman/README.md](postman/README.md)
- Security review (spec section 8, point by point): [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)
- Adding another gateway: [docs/ADD_A_GATEWAY.md](docs/ADD_A_GATEWAY.md)
- Why each file exists: [docs/learning/](docs/learning/)

## Requirements

- Node 24 (`nvm use` reads `.nvmrc`)
- Docker Desktop (for Postgres)

## Run it locally

```bash
nvm use
npm ci
cp .env.example .env      # then fill ADMIN_KEY and ENCRYPTION_KEY (commands are in the file)
docker compose up -d      # Postgres on localhost:5434
npm run db:migrate        # create the tables
npm run start:dev
```

Then open `http://localhost:8086/health` and `http://localhost:8086/docs` (click Authorize and paste your `ADMIN_KEY` as `admin-key`).

## Integrate a new client app in 5 steps

A "client app" is one of your products (Go Style, Pick&Go ...) that takes payments through this service.

**1. Register the app (admin).** `POST /v1/admin/client-apps` with the `x-admin-key` header:

```json
{ "name": "Go Style", "initialApiKeyMode": "test", "returnOrigins": ["https://gostyle.example.com"] }
```

The answer contains the API key (`psk_test_...`) **once**. Store it in the app's secret store. `returnOrigins` lists where customers may be sent back to after paying. Any other `returnUrl` is refused.

**2. Connect a gateway (admin).** `POST /v1/admin/client-apps/{clientAppId}/gateway-connections`:

```json
{ "provider": "kashier", "mode": "test", "credentials": { "secretKey": "...", "apiKey": "...", "merchantId": "MID-..." } }
```

Credentials are encrypted and never shown again. A test API key only ever uses test connections.

**3. Set the webhook URL (admin).** `PUT /v1/admin/client-apps/{clientAppId}/webhook-endpoint` with `{ "url": "https://gostyle.example.com/hooks/payments" }`. The answer contains the signing secret (`whsec_...`) **once**. Give it to the app.

**4. Take a payment (the app).** `POST /v1/payments` with `x-api-key` and a fresh `Idempotency-Key` (reuse it only to retry the same request):

```json
{ "externalOrderId": "order_10045", "amount": 10000, "currency": "EGP",
  "customer": { "email": "customer@example.com", "reference": "cust_8842" },
  "returnUrl": "https://gostyle.example.com/orders/10045/paid" }
```

Amounts are in minor units (10000 = 100.00 EGP). Send the customer to `checkoutUrl`. After paying, they come back to your `returnUrl` with `?paymentId=...&status=...`. That redirect is only a hint, never proof of payment.

**5. Trust webhooks (the app).** For each webhook:
1. Check the signature on the raw body.
2. Reject a timestamp more than 5 minutes old.
3. Ignore an `id` you already handled.
4. Act on `data.status`.

Or ask `GET /v1/payments/{paymentId}`. For example, in Node:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function isValidWebhook(rawBody, headers, secret) {
  const timestamp = headers['x-payment-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = 'v1=' + createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const given = String(headers['x-payment-signature'] ?? '');
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
```

Refunds: `POST /v1/payments/{paymentId}/refunds` with an `Idempotency-Key`, and an optional `amount` for a partial refund. Read `status` in the answer (SUCCEEDED, FAILED or PENDING).

**Going live:**
1. Issue a live key (`POST /v1/admin/client-apps/{id}/api-keys` with `mode: "live"`).
2. Add a live gateway connection.
3. Use an https webhook URL.

Every endpoint, field and error is described in Swagger at `/docs`.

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
| `npm run db:migrate` | Apply database migrations (`prisma migrate deploy`) |
| `npm run postman:build` | Rebuild the Postman collection and environments from `postman/build-collection.mjs` |
| `npm run gate` | The full quality gate: typecheck, lint, unit, e2e, docs export, app plus Newman, dash check |
| `npm run lint` | Lint with oxlint |
| `npm run typecheck` | Type-check everything, including tests |
| `npm run format` | Format with Prettier |

## Docker

```bash
docker compose --profile app up --build
```

Builds the production image and runs it next to Postgres. Without `--profile app`, only Postgres starts.
