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

const setupFolder = folder(
  '00 Setup (admin)',
  'Creates a client app, its allowed return origin, gateway connections and the client webhook URL. Saves clientAppId, apiKey and gatewayConnectionId into the environment.\n\nRequests are added from Phase 3 on.',
  [],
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
  "No API key (401), wrong API key (401), app A reading app B's payment (404), missing Idempotency-Key (400), same Idempotency-Key with a different body (422).\n\nRequests are added from Phase 3 on.",
  [],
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
