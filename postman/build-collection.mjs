// Builds postman/payment-service.postman_collection.json from the readable definitions below.
// Run: npm run postman:build
//
// Why a builder: the collection is hand-curated (order, saved ids, test scripts), but editing a
// large JSON file by hand is error-prone. Each request is written once here, as plain JavaScript,
// and this script turns it into the Postman v2.1 format.

import { writeFileSync } from 'node:fs';

const COLLECTION_ID = '9c8fbd08-a515-439a-9111-5232d52adfb2';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const lines = (script) =>
  script
    .replace(/^\n/, '')
    .replace(/\n\s*$/, '')
    .split('\n')
    .map((line) => line.replace(/^ {4}/, ''));

const apiKeyAuth = (header, variable) => ({
  type: 'apikey',
  apikey: [
    { key: 'key', value: header, type: 'string' },
    { key: 'value', value: `{{${variable}}}`, type: 'string' },
    { key: 'in', value: 'header', type: 'string' },
  ],
});

const NO_AUTH = { type: 'noauth' };

/** Header auth with a literal value, for the security checks that send wrong keys on purpose. */
const literalHeaderAuth = (header, value) => ({
  type: 'apikey',
  apikey: [
    { key: 'key', value: header, type: 'string' },
    { key: 'value', value, type: 'string' },
    { key: 'in', value: 'header', type: 'string' },
  ],
});

const CLIENT_AUTH = apiKeyAuth('x-api-key', 'apiKey');

/** Test script lines that check the status code. */
const expectStatus = (code) => `
    pm.test('status is ${code}', () => {
      pm.response.to.have.status(${code});
    });
`;

/** Test script for an expected error: status and error code. */
const expectError = (status, code) => `${expectStatus(status)}
    pm.test('error code is ${code}', () => {
      pm.expect(pm.response.json().error.code).to.eql('${code}');
    });
`;

/**
 * One request.
 * path: '/v1/payments/{{paymentId}}' (variables allowed). query: { key: value }.
 * tests and prerequest: script source as a string.
 */
function request({
  name,
  operationId,
  description = '',
  method = 'GET',
  path,
  query,
  headers = {},
  body,
  auth,
  prerequest,
  tests,
}) {
  const queryList = Object.entries(query ?? {}).map(([key, value]) => ({ key, value }));
  const queryString = queryList.length
    ? `?${queryList.map(({ key, value }) => `${key}=${value}`).join('&')}`
    : '';
  const events = [];
  if (prerequest) {
    events.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: lines(prerequest) } });
  }
  if (tests) {
    events.push({ listen: 'test', script: { type: 'text/javascript', exec: lines(tests) } });
  }
  const headerList = Object.entries(headers).map(([key, value]) => ({ key, value }));
  if (body !== undefined) headerList.push({ key: 'Content-Type', value: 'application/json' });

  return {
    name,
    event: events,
    request: {
      ...(auth ? { auth } : {}),
      method,
      header: headerList,
      ...(body !== undefined
        ? {
            body: {
              mode: 'raw',
              raw: typeof body === 'string' ? body : JSON.stringify(body, null, 2),
              options: { raw: { language: 'json' } },
            },
          }
        : {}),
      url: {
        raw: `{{baseUrl}}${path}${queryString}`,
        host: ['{{baseUrl}}'],
        path: path.split('/').filter(Boolean),
        ...(queryList.length ? { query: queryList } : {}),
      },
      description: `operationId: ${operationId}${description ? `\n\n${description}` : ''}`,
    },
    response: [],
  };
}

const folder = (name, description, items, auth) => ({
  name,
  description,
  ...(auth ? { auth } : {}),
  item: items,
});

// ---------------------------------------------------------------------------
// Collection-level scripts
// ---------------------------------------------------------------------------

const COLLECTION_PREREQUEST = `
    // Runs before every request: a fresh Idempotency-Key each time.
    // The previous key is kept, so a request that tests idempotency can reuse it on purpose
    // by adding this line to its own pre-request script (it runs after this one):
    //   pm.environment.set('idempotencyKey', pm.environment.get('previousIdempotencyKey'));
    pm.environment.set('previousIdempotencyKey', pm.environment.get('idempotencyKey') || '');
    pm.environment.set('idempotencyKey', pm.variables.replaceIn('{{$guid}}'));
`;

const COLLECTION_TESTS = `
    // Runs after every request: checks every endpoint gets for free.
    pm.test('response has a correlation id', () => {
      pm.response.to.have.header('x-correlation-id');
    });
    if (pm.response.code >= 400) {
      pm.test('error uses the standard shape', () => {
        const body = pm.response.json();
        pm.expect(body.error.code).to.be.a('string');
        pm.expect(body.error.message).to.be.a('string');
        pm.expect(body.correlationId).to.eql(pm.response.headers.get('x-correlation-id'));
      });
    }
`;

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

const ADMIN_APPS = '/v1/admin/client-apps';
const APP = `${ADMIN_APPS}/{{clientAppId}}`;

const setupFolder = folder(
  '00 Setup (admin)',
  'Creates a client app, its allowed return origin, gateway connections and the client webhook URL. Saves clientAppId, apiKey and gatewayConnectionId into the environment.\n\nAlso walks through every client app admin action: keys (issue, rotate, revoke), return origins, rename, delete, audit log.',
  [
    request({
      name: 'Create client app',
      operationId: 'createClientApp',
      description: 'Creates the demo app with a test API key. Saves clientAppId, apiKey and apiKeyId.',
      method: 'POST',
      path: ADMIN_APPS,
      body: {
        name: 'Postman demo app {{$timestamp}}',
        initialApiKeyMode: 'test',
        returnOrigins: ['https://example.com'],
      },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('returns the full key once', () => {
          pm.expect(body.apiKey.key).to.match(/^psk_test_/);
          pm.expect(body.apiKey.key.startsWith(body.apiKey.prefix)).to.eql(true);
        });
        pm.environment.set('clientAppId', body.clientApp.id);
        pm.environment.set('apiKey', body.apiKey.key);
        pm.environment.set('apiKeyId', body.apiKey.id);
      `,
    }),
    request({
      name: 'Get client app',
      operationId: 'getClientApp',
      description: 'Keys are listed by prefix only. The full key is never shown again.',
      path: APP,
      tests: `${expectStatus(200)}
        const body = pm.response.json();
        pm.test('never shows the full key', () => {
          pm.expect(JSON.stringify(body)).to.not.include(pm.environment.get('apiKey'));
        });
        pm.test('lists the key and the return origin', () => {
          pm.expect(body.apiKeys[0].status).to.eql('active');
          pm.expect(body.returnOrigins[0].origin).to.eql('https://example.com');
        });
      `,
    }),
    request({
      name: 'List client apps',
      operationId: 'listClientApps',
      path: ADMIN_APPS,
      query: { limit: '20', offset: '0' },
      tests: `${expectStatus(200)}
        pm.test('has a page of apps', () => {
          const body = pm.response.json();
          pm.expect(body.items).to.be.an('array');
          pm.expect(body.total).to.be.at.least(1);
        });
      `,
    }),
    request({
      name: 'Add return origin',
      operationId: 'addReturnOrigin',
      description: 'Adds http://localhost:3000 (http is allowed for localhost only). Saves returnOriginId.',
      method: 'POST',
      path: `${APP}/return-origins`,
      body: { origin: 'http://localhost:3000' },
      tests: `${expectStatus(201)}
        pm.environment.set('returnOriginId', pm.response.json().id);
      `,
    }),
    request({
      name: 'Who am I (client API key)',
      operationId: 'getCurrentClientApp',
      description: 'Uses the client API key, not the admin key, to check the key works.',
      path: '/v1/client-app',
      auth: CLIENT_AUTH,
      tests: `${expectStatus(200)}
        pm.test('is the demo app', () => {
          pm.expect(pm.response.json().id).to.eql(pm.environment.get('clientAppId'));
        });
      `,
    }),
    request({
      name: 'List payment providers',
      operationId: 'listPaymentProviders',
      path: '/v1/admin/providers',
      tests: `${expectStatus(200)}
        pm.test('kashier is available', () => {
          const names = pm.response.json().items.map((p) => p.name);
          pm.expect(names).to.include('kashier');
        });
      `,
    }),
    request({
      name: 'Add Kashier test connection',
      operationId: 'createGatewayConnection',
      description:
        'Uses kashierSecretKey, kashierPaymentApiKey and kashierMerchantId from the environment. When they are empty (for example in CI), harmless placeholders are used: the connection then works for the webhook simulator but cannot create real Kashier checkouts. Saves kashierConnectionId and gatewayConnectionId.',
      method: 'POST',
      path: `${APP}/gateway-connections`,
      prerequest: `
        // Real keys if you filled them in, placeholders otherwise.
        const env = pm.environment;
        env.set('kashierSecretKeyToUse', env.get('kashierSecretKey') || 'postman-placeholder-secret');
        env.set('kashierMerchantIdToUse', env.get('kashierMerchantId') || 'MID-0-0');
        if (!env.get('kashierPaymentApiKey')) {
          // The webhook simulator signs with the same value, so it must be saved.
          env.set('kashierPaymentApiKey', 'postman-placeholder-' + pm.variables.replaceIn('{{$guid}}'));
        }
      `,
      body: {
        provider: 'kashier',
        mode: 'test',
        label: 'Kashier test account',
        credentials: {
          secretKey: '{{kashierSecretKeyToUse}}',
          apiKey: '{{kashierPaymentApiKey}}',
          merchantId: '{{kashierMerchantIdToUse}}',
        },
        priority: 10,
        supportedCurrencies: ['EGP'],
      },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('never returns the credentials', () => {
          pm.expect(body.credentialsConfigured).to.eql(true);
          pm.expect(JSON.stringify(body)).to.not.include(pm.environment.get('kashierSecretKeyToUse'));
        });
        pm.environment.set('kashierConnectionId', body.id);
        pm.environment.set('gatewayConnectionId', body.id);
      `,
    }),
    request({
      name: 'Add fake gateway connection',
      operationId: 'createGatewayConnection',
      description:
        'The pretend gateway, used by the automated folders (paymentProvider = fake). Only exists when FAKE_PROVIDER_ENABLED=true. Saves fakeConnectionId.',
      method: 'POST',
      path: `${APP}/gateway-connections`,
      body: { provider: 'fake', mode: 'test', label: 'Fake gateway', credentials: {}, priority: 20 },
      tests: `${expectStatus(201)}
        pm.environment.set('fakeConnectionId', pm.response.json().id);
      `,
    }),
    request({
      name: 'List gateway connections',
      operationId: 'listGatewayConnections',
      path: `${APP}/gateway-connections`,
      tests: `${expectStatus(200)}
        pm.test('sorted by priority: kashier first', () => {
          const items = pm.response.json().items;
          pm.expect(items[0].provider).to.eql('kashier');
          pm.expect(items[1].provider).to.eql('fake');
        });
      `,
    }),
    request({
      name: 'Get gateway connection',
      operationId: 'getGatewayConnection',
      path: `${APP}/gateway-connections/{{kashierConnectionId}}`,
      tests: `${expectStatus(200)}
        pm.test('shows the webhook URL to give Kashier', () => {
          pm.expect(pm.response.json().webhookUrl).to.include('/v1/webhooks/kashier/');
        });
      `,
    }),
    request({
      name: 'Make fake connection a fallback',
      operationId: 'updateGatewayConnection',
      method: 'PATCH',
      path: `${APP}/gateway-connections/{{fakeConnectionId}}`,
      body: { isFallback: true },
      tests: `${expectStatus(200)}
        pm.test('is a fallback now', () => {
          pm.expect(pm.response.json().isFallback).to.eql(true);
        });
      `,
    }),
    request({
      name: 'Add throwaway gateway connection',
      operationId: 'createGatewayConnection',
      method: 'POST',
      path: `${APP}/gateway-connections`,
      body: { provider: 'fake', mode: 'live', credentials: {}, isEnabled: false },
      tests: `${expectStatus(201)}
        pm.environment.set('throwawayConnectionId', pm.response.json().id);
      `,
    }),
    request({
      name: 'Delete throwaway gateway connection',
      operationId: 'deleteGatewayConnection',
      description: 'Allowed because no payment used it.',
      method: 'DELETE',
      path: `${APP}/gateway-connections/{{throwawayConnectionId}}`,
      tests: expectStatus(204),
    }),
    request({
      name: 'Issue extra API key',
      operationId: 'issueApiKey',
      method: 'POST',
      path: `${APP}/api-keys`,
      body: { mode: 'test', label: 'postman extra' },
      tests: `${expectStatus(201)}
        pm.environment.set('extraApiKeyId', pm.response.json().id);
      `,
    }),
    request({
      name: 'Revoke extra API key',
      operationId: 'revokeApiKey',
      method: 'POST',
      path: `${APP}/api-keys/{{extraApiKeyId}}/revoke`,
      tests: `${expectStatus(200)}
        pm.test('key is revoked', () => {
          pm.expect(pm.response.json().status).to.eql('revoked');
        });
      `,
    }),
    request({
      name: 'Rotate API key',
      operationId: 'rotateApiKey',
      description: 'The old key keeps working for 1 hour. Saves the new key as apiKey.',
      method: 'POST',
      path: `${APP}/api-keys/{{apiKeyId}}/rotate`,
      body: { graceHours: 1 },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('old key is expiring, new key is active', () => {
          pm.expect(body.previousApiKey.status).to.eql('expiring');
          pm.expect(body.newApiKey.status).to.eql('active');
        });
        pm.environment.set('apiKey', body.newApiKey.key);
        pm.environment.set('apiKeyId', body.newApiKey.id);
      `,
    }),
    request({
      name: 'Rename client app',
      operationId: 'updateClientApp',
      method: 'PATCH',
      path: APP,
      body: { name: 'Postman demo app' },
      tests: `${expectStatus(200)}
        pm.test('name changed', () => {
          pm.expect(pm.response.json().name).to.eql('Postman demo app');
        });
      `,
    }),
    request({
      name: 'Remove return origin',
      operationId: 'removeReturnOrigin',
      method: 'DELETE',
      path: `${APP}/return-origins/{{returnOriginId}}`,
      tests: expectStatus(204),
    }),
    request({
      name: 'Create throwaway client app',
      operationId: 'createClientApp',
      method: 'POST',
      path: ADMIN_APPS,
      body: { name: 'Postman throwaway {{$timestamp}}' },
      tests: `${expectStatus(201)}
        pm.environment.set('throwawayClientAppId', pm.response.json().clientApp.id);
      `,
    }),
    request({
      name: 'Delete throwaway client app',
      operationId: 'deleteClientApp',
      description: 'Allowed because it never took a payment.',
      method: 'DELETE',
      path: `${ADMIN_APPS}/{{throwawayClientAppId}}`,
      tests: expectStatus(204),
    }),
    request({
      name: 'Audit log of the demo app',
      operationId: 'listAuditLogs',
      path: '/v1/admin/audit-logs',
      query: { entityType: 'client_app', entityId: '{{clientAppId}}' },
      tests: `${expectStatus(200)}
        pm.test('has the create and rename entries', () => {
          const actions = pm.response.json().items.map((entry) => entry.action);
          pm.expect(actions).to.include('client_app.created');
          pm.expect(actions).to.include('client_app.updated');
        });
      `,
    }),
  ],
  apiKeyAuth('x-admin-key', 'adminKey'),
);

const happyPathFolder = folder(
  '01 Happy path',
  'Create a payment, pay, then get the payment and see SUCCEEDED.\n\nRequests are added in Phase 7.',
  [],
);

const failureFolder = folder(
  '02 Failure and retry',
  'Create a payment, fail the payment, retry with a new attempt, cancel.\n\nRequests are added in Phase 7.',
  [],
);

const refundsFolder = folder(
  '03 Refunds',
  'Full refund, partial refund, and refunding more than was paid (expects an error).\n\nRequests are added in Phase 10.',
  [],
);

const webhookFolder = folder(
  '04 Webhook simulator',
  'Sends fake Kashier webhooks to our own endpoint, signed exactly like Kashier does (uses kashierPaymentApiKey). Valid signature, broken signature (rejected) and duplicate (409). Lets you test webhooks without ngrok.\n\nRequests are added in Phase 8.',
  [],
  NO_AUTH,
);

const securityFolder = folder(
  '05 Security checks',
  "No API key (401), wrong API key (401), keys used on the wrong side (401), app A reading app B's payment (404), missing Idempotency-Key (400), same Idempotency-Key with a different body (422).",
  [
    request({
      name: 'Admin endpoint without admin key',
      operationId: 'listClientApps',
      path: ADMIN_APPS,
      auth: NO_AUTH,
      tests: expectError(401, 'UNAUTHORIZED'),
    }),
    request({
      name: 'Admin endpoint with wrong admin key',
      operationId: 'listClientApps',
      path: ADMIN_APPS,
      auth: literalHeaderAuth('x-admin-key', 'not-the-admin-key'),
      tests: expectError(401, 'UNAUTHORIZED'),
    }),
    request({
      name: 'Admin endpoint with a client API key',
      operationId: 'listClientApps',
      description: 'A client API key must never open admin endpoints.',
      path: ADMIN_APPS,
      auth: CLIENT_AUTH,
      tests: expectError(401, 'UNAUTHORIZED'),
    }),
    request({
      name: 'Client endpoint without API key',
      operationId: 'getCurrentClientApp',
      path: '/v1/client-app',
      auth: NO_AUTH,
      tests: expectError(401, 'UNAUTHORIZED'),
    }),
    request({
      name: 'Client endpoint with wrong API key',
      operationId: 'getCurrentClientApp',
      path: '/v1/client-app',
      auth: literalHeaderAuth(
        'x-api-key',
        'psk_test_aaaaaaaaaaaa_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ),
      tests: expectError(401, 'UNAUTHORIZED'),
    }),
    request({
      name: 'Client endpoint with the admin key',
      operationId: 'getCurrentClientApp',
      description: 'The admin key is not a client API key.',
      path: '/v1/client-app',
      auth: apiKeyAuth('x-api-key', 'adminKey'),
      tests: expectError(401, 'UNAUTHORIZED'),
    }),
  ],
);

const healthFolder = folder(
  'Health',
  'Public liveness and readiness checks. No API key.',
  [
    request({
      name: 'Get health',
      operationId: 'getHealth',
      description: 'Returns ok when the service can answer requests.',
      path: '/health',
      tests: `
        pm.test('status is 200', () => {
          pm.response.to.have.status(200);
        });
        const body = pm.response.json();
        pm.test('service reports ok', () => {
          pm.expect(body.status).to.eql('ok');
        });
        pm.test('has version and uptime', () => {
          pm.expect(body.version).to.be.a('string');
          pm.expect(body.uptimeSeconds).to.be.a('number');
        });
      `,
    }),
    request({
      name: 'Get readiness',
      operationId: 'getReadiness',
      description: 'Returns ok only when the database answers.',
      path: '/health/ready',
      tests: `
        pm.test('status is 200', () => {
          pm.response.to.have.status(200);
        });
        pm.test('database is up', () => {
          pm.expect(pm.response.json().database).to.eql('up');
        });
      `,
    }),
  ],
  NO_AUTH,
);

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

const collection = {
  info: {
    _postman_id: COLLECTION_ID,
    name: 'Payment Service',
    description:
      'Curated requests for the payment service, in the order a real integration runs them.\n\nFolders follow the Swagger tags. Each request names its Swagger operationId in its description.\n\nAuth is set once: the collection sends x-api-key from {{apiKey}}, the admin folder overrides it with x-admin-key from {{adminKey}}, and public folders (Health, Webhook simulator) send no key.\n\nGenerated from postman/build-collection.mjs (npm run postman:build). See postman/README.md for setup.',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: apiKeyAuth('x-api-key', 'apiKey'),
  event: [
    { listen: 'prerequest', script: { type: 'text/javascript', exec: lines(COLLECTION_PREREQUEST) } },
    { listen: 'test', script: { type: 'text/javascript', exec: lines(COLLECTION_TESTS) } },
  ],
  item: [
    setupFolder,
    happyPathFolder,
    failureFolder,
    refundsFolder,
    webhookFolder,
    securityFolder,
    healthFolder,
  ],
};

const outFile = new URL('./payment-service.postman_collection.json', import.meta.url);
writeFileSync(outFile, `${JSON.stringify(collection, null, 2)}\n`);
console.log(`Postman collection written to ${outFile.pathname}`);

// Environments: every variable the scripts use, secrets typed "secret" and always empty in git.
const SECRET_VARIABLES = [
  'adminKey',
  'apiKey',
  'kashierPaymentApiKey',
  'kashierSecretKey',
  'kashierMerchantId',
];
// [name, default value]. paymentProvider picks the gateway for the payment folders:
// "fake" runs fully automated, "kashier" needs real test keys and paying in the browser.
const PLAIN_VARIABLES = [
  ['paymentProvider', 'fake'],
  ['clientAppId', ''],
  ['apiKeyId', ''],
  ['extraApiKeyId', ''],
  ['returnOriginId', ''],
  ['throwawayClientAppId', ''],
  ['gatewayConnectionId', ''],
  ['kashierConnectionId', ''],
  ['fakeConnectionId', ''],
  ['throwawayConnectionId', ''],
  ['kashierSecretKeyToUse', ''],
  ['kashierMerchantIdToUse', ''],
  ['paymentId', ''],
  ['attemptId', ''],
  ['refundId', ''],
  ['idempotencyKey', ''],
  ['previousIdempotencyKey', ''],
];

function writeEnvironment(fileName, id, name, baseUrl) {
  const values = [
    { key: 'baseUrl', value: baseUrl, type: 'default', enabled: true },
    ...SECRET_VARIABLES.map((key) => ({ key, value: '', type: 'secret', enabled: true })),
    ...PLAIN_VARIABLES.map(([key, value]) => ({ key, value, type: 'default', enabled: true })),
  ];
  const file = new URL(`./${fileName}`, import.meta.url);
  writeFileSync(
    file,
    `${JSON.stringify({ id, name, values, _postman_variable_scope: 'environment' }, null, 2)}\n`,
  );
  console.log(`Postman environment written to ${file.pathname}`);
}

writeEnvironment(
  'local.postman_environment.json',
  'a5db5366-54df-42d5-a30c-9bee4f7a2b48',
  'Payment Service: local',
  'http://localhost:8086',
);
writeEnvironment(
  'staging.postman_environment.json',
  '2d379b0d-2104-457b-ba9b-11deea72b82e',
  'Payment Service: staging',
  'https://payments.staging.example.com',
);
