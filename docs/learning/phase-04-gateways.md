# Phase 4: Encryption, gateway connections, provider registry and selector

What this phase added:
- Encryption for secrets at rest.
- Admin CRUD for gateway connections (credentials are encrypted and never returned).
- The `PaymentProviderPort` contract every gateway adapter fulfils.
- The `ProviderRegistry`, the `GatewaySelector`, a Kashier adapter skeleton, and a complete fake gateway for local testing.

## The big ideas

- **Switching gateway is a data change.** A client app has several connections. Each payment picks one by rules: the API key's mode, the currency, an optional requested provider, marketplace support, then priority, with optional fallbacks. Changing `priority` or `isEnabled` through the admin API moves traffic, with no deploy.
- **Adapters are the only provider-specific code.** Everything Kashier-specific lives in `src/modules/gateways/providers/kashier/`. The rest of the service talks to `PaymentProviderPort` and receives normalized statuses.
- **Secrets stay secret.** Credentials are encrypted with AES-256-GCM before they reach the database, decrypted only right before a gateway call, and never returned or logged. Each ciphertext is bound to its connection id.

## Files

### `src/shared/infrastructure/crypto/encryption.service.ts` and `key-provider.ts`
- **What:** AES-256-GCM encrypt and decrypt, with a fresh random 12-byte IV each time. It stores ciphertext, iv, auth tag and key id (`EncryptedValue`). `KeyProvider` is the port for where keys come from. `EnvKeyProvider` reads `ENCRYPTION_KEY` (32 bytes, base64) and `ENCRYPTION_KEY_ID`.
- **Why this way:**
  - **GCM authenticates:** any change to the stored bytes makes decryption fail, so nothing decrypts to garbage silently.
  - **The "aad" (additional authenticated data)** is `gateway-connection:<id>`. Copying one row's ciphertext onto another row fails to decrypt, so nobody can redirect payments to another merchant account by swapping rows.
  - **The key id** makes key rotation and a later move to a cloud KMS possible: implement another `KeyProvider`.
- **Without it:** a database leak would leak every merchant's gateway secrets.
- **Reusable:** yes.

### `src/modules/gateways/application/payment-provider.port.ts`
- **What:** the contract from spec section 6: `capabilities`, `validateCredentials`, `createCheckout`, `getPaymentStatus`, `refund`, `verifyWebhook` and `parseWebhook`, plus the normalized types (statuses, checkout result, refund result, webhook event).
- **Why this way:** it is a plain TypeScript interface. Adapters convert everything to our own words (`SUCCEEDED`, `FAILED` and so on), so gateway status names never reach the domain.
- **Reusable:** the pattern is the heart of a multi-gateway service.

### `src/modules/gateways/application/provider-request.error.ts`
- **What:** the error adapters throw, with `retryable`.
- **Why this way:** fallback to another connection only makes sense for retryable failures (timeouts, 5xx). Bad credentials would fail on every retry.
- **Reusable:** yes.

### `src/modules/gateways/application/provider-registry.ts`
- **What:** a name-to-adapter map, built once in `gateways.module.ts`.
- **Why this way:** adding a gateway is one adapter class plus one line in that list. The fake gateway is only added when `FAKE_PROVIDER_ENABLED=true`.
- **Reusable:** yes.

### `src/modules/gateways/domain/gateway-selection.ts`
- **What:** the pure selection rules: filter, then sort by priority, then the primary followed by the connections marked as fallback.
- **Why this way:**
  - It is pure, so every rule has a unit test.
  - A requested provider never silently switches to another gateway.
  - A marketplace payment fails clearly (`CONNECTED_ACCOUNTS_NOT_SUPPORTED`) when no connection supports connected accounts, as asked in the brief.
- **Specific:** to this service.

### `src/modules/gateways/application/gateway-selector.ts`
- **What:** loads a client app's connections and applies those rules. The payment use case (Phase 7) calls it.

### Use cases (`application/use-cases/*`)
- **Create:**
  - The provider adapter validates the credentials.
  - Settings are checked against the provider's capabilities (currencies, connected accounts).
  - Credentials are encrypted.
  - The audit entry has no credentials.
- **Update:** changes routing fields, or replaces all credentials at once. Provider and mode never change: create a new connection instead.
- **Delete:** refused (409 `GATEWAY_CONNECTION_IN_USE`) once payments used the connection. Disable it instead.

### `src/modules/gateways/infrastructure/*`
- **What:** the Prisma repository (credentials as four columns) and `EncryptedCredentialsCipher` (credentials JSON in, `EncryptedValue` out).

### `src/modules/gateways/providers/kashier/*`
- **What:** the Kashier credentials check and capabilities, from the Kashier docs:
  - `secretKey` goes raw in the `Authorization` header;
  - `apiKey` (the Payment API Key) goes in the `api-key` header and also signs webhooks;
  - `merchantId` looks like `MID-123-456`;
  - currencies are EGP, USD, GBP and EUR.

  The HTTP calls come in Phase 6.

### `src/modules/gateways/providers/fake/fake-payment.provider.ts`
- **What:** a pretend gateway that keeps sessions in memory, with no network calls.
- **Why this way:**
  - Test code (and, from Phase 7, the "Testing: Fake Gateway" endpoints) can complete, fail, expire or cancel a session, or pay a different amount to exercise the amount check.
  - Credentials `{ "behaviour": "unavailable" }` make it fail with a retryable error, to test fallback.
  - It lets the whole flow run in e2e tests and Postman without real money or real keys.
  - Env validation refuses it in production.
- **Specific:** to testing.

### `src/modules/gateways/interface/*`
- **What:** `GET /v1/admin/providers`, and CRUD under `/v1/admin/client-apps/:clientAppId/gateway-connections`.
- **Why this way:** responses show `credentialsConfigured: true` and the `webhookUrl` to give the gateway, never the credentials. Swagger has named examples for a Kashier connection, a fake one, and a fake one that is always down.

## Configuration added

- **`ENCRYPTION_KEY`:** required, 32 bytes base64 (`openssl rand -base64 32`).
- **`ENCRYPTION_KEY_ID`:** defaults to `k1`.
- **`PUBLIC_BASE_URL`:** defaults to `http://localhost:PORT`; production requires https.
- **`FAKE_PROVIDER_ENABLED`:** on in local by default, refused in production.

## Fixes made in this phase (and why)

- **Lint now fails on warnings** (`--deny-warnings`). Phase 3 had passed with two `no-misused-spread` warnings: lint exits 0 on warnings, and the gate output I read was filtered. The mapper now uses `Object.assign` instead of spreading DTO objects.
- **Kashier credentials:** the merchant id format was checked before trimming spaces. That was a real bug, which the unit test caught.
- **Production env tests:** these now pass an https `PUBLIC_BASE_URL`. That reflects the new, stricter rule; what the tests check is unchanged.
- **E2E helper `addConnection`:** it was `async`, so it returned a Promise and `.expect()` was missing. It now returns the supertest request directly.

## Tests

- **Unit:**
  - encryption: round-trip, fresh IV, tampering, aad mismatch, wrong key, unknown key id, wrong key size;
  - every selection rule;
  - Kashier credentials;
  - the fake gateway's behaviour;
  - the new env rules.
- **E2E (`test/gateway-connections.e2e-spec.ts`):**
  - providers list;
  - credentials encrypted in the database, never returned or audited;
  - ciphertext swapped between connections fails;
  - validation errors that don't echo secrets;
  - update and credential replacement;
  - another app gets 404;
  - delete;
  - the selector, including switching gateway by disabling a connection.
