# Postman

A curated collection for testing the payment service by hand (Postman) or from the terminal (Newman).

| File | What it is |
|------|------------|
| `payment-service.postman_collection.json` | All requests, with test scripts, in run order |
| `local.postman_environment.json` | Variables for your machine (`http://localhost:8086`) |
| `staging.postman_environment.json` | Variables for staging (set `baseUrl` to the real staging URL) |

## Get started in 5 steps

1. **Import the collection:** in Postman, File > Import, pick `payment-service.postman_collection.json`.
2. **Import an environment:** import `local.postman_environment.json` (and staging if you need it), then select it in the top right.
3. **Fill the secrets:** open the environment and put `adminKey`, `apiKey` and `kashierPaymentApiKey` in the **Current value** column. For Telr, optionally `telrStoreId`, `telrAuthKey` and `telrAdviceSecret` (your Telr test store; placeholders are used when empty). Current values stay on your machine and are never written back to these files, so secrets never reach git.
4. **Run "00 Setup (admin)":** it creates a client app, a gateway connection and a webhook URL pointing at the built-in test receiver. It saves `clientAppId`, `apiKey`, `gatewayConnectionId` and `webhookSigningSecret` for the next folders.
5. **Run the other folders in order:** each request saves the ids the next one needs. The only manual step is paying in the browser in "01 Happy path".

The service must be running first (`npm run start:dev`).

## From the terminal (Newman)

```bash
npm run test:postman
```

Runs the whole collection against the local environment. Pass secrets on the command line, not in the file:

```bash
npm run test:postman -- --env-var adminKey=your-admin-key
```

`npm run test:postman:ci` does the same and writes a JUnit report to `reports/postman-junit.xml` for CI.

## How the scripts work

- **Auth is set once.** The collection sends `x-api-key: {{apiKey}}`. The admin folder overrides it with `x-admin-key: {{adminKey}}`. Health and the webhook simulator send no key.
- **Idempotency keys are automatic.** Before every request, the collection script puts a fresh UUID in `idempotencyKey` and keeps the previous one in `previousIdempotencyKey`. A request that tests idempotency reuses the old key on purpose with one line in its own pre-request script.
- **Waiting for webhooks.** Webhooks to client apps are sent by a background job every few seconds. "Client app receives the payment.succeeded webhook" therefore repeats itself (up to 20 times, 1 second apart) during a collection run or Newman. When you click Send by hand in the Postman app, just click again after a few seconds.
- **Every response is checked.** The collection test script checks that every response has an `x-correlation-id` header and that every error uses the standard shape `{ error: { code, message }, correlationId }`.

## Postman and Swagger

Every request's description starts with the Swagger `operationId` it calls (for example `operationId: getHealth`), so the two never drift apart unnoticed.

You can also import `{{baseUrl}}/docs-json` into Postman to generate a request for every endpoint automatically. That is handy for quick exploring of a new endpoint. For real testing, use this curated collection: it has the run order, the saved ids and the test scripts, which a generated collection does not.
