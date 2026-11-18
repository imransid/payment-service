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
  followRedirects = true,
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
    ...(followRedirects ? {} : { protocolProfileBehavior: { followRedirects: false } }),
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
      name: 'Set webhook URL (test receiver)',
      operationId: 'setWebhookEndpoint',
      description:
        'Points the demo app at the built-in test receiver, which checks signatures like a real client app. Saves webhookSigningSecret (shown only now). On staging, use your own https URL instead.',
      method: 'PUT',
      path: `${APP}/webhook-endpoint`,
      body: { url: '{{baseUrl}}/v1/testing/webhook-receiver/{{clientAppId}}' },
      tests: `${expectStatus(200)}
        const body = pm.response.json();
        pm.test('shows the signing secret once', () => {
          pm.expect(body.signingSecret).to.match(/^whsec_/);
          pm.expect(body.isEnabled).to.eql(true);
        });
        pm.environment.set('webhookSigningSecret', body.signingSecret);
      `,
    }),
    request({
      name: 'Get webhook URL',
      operationId: 'getWebhookEndpoint',
      path: `${APP}/webhook-endpoint`,
      tests: `${expectStatus(200)}
        pm.test('never shows the secret again', () => {
          pm.expect(pm.response.json().signingSecret).to.eql(null);
        });
      `,
    }),
    request({
      name: 'Rotate webhook signing secret',
      operationId: 'rotateWebhookSecret',
      description: 'A new secret, shown once. Saves it as webhookSigningSecret.',
      method: 'POST',
      path: `${APP}/webhook-endpoint/rotate-secret`,
      tests: `${expectStatus(200)}
        const secret = pm.response.json().signingSecret;
        pm.test('is a new secret', () => {
          pm.expect(secret).to.match(/^whsec_/);
          pm.expect(secret).to.not.eql(pm.environment.get('webhookSigningSecret'));
        });
        pm.environment.set('webhookSigningSecret', secret);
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
      name: 'Add Telr test connection',
      operationId: 'createGatewayConnection',
      description:
        'Uses telrStoreId, telrAuthKey and telrAdviceSecret from the environment (your Telr TEST store). When they are empty, placeholders are used: the connection then exists for the routing, kill switch and advice simulator requests, but cannot create real Telr orders. Not a fallback, so the payment folders never use it. Saves telrConnectionId.',
      method: 'POST',
      path: `${APP}/gateway-connections`,
      prerequest: `
        const env = pm.environment;
        env.set('telrStoreIdToUse', env.get('telrStoreId') || '1');
        env.set('telrAuthKeyToUse', env.get('telrAuthKey') || 'postman-placeholder-auth-key');
        if (!env.get('telrAdviceSecret')) {
          // The advice simulator signs with the same value, so it must be saved.
          env.set('telrAdviceSecret', 'postman-placeholder-' + pm.variables.replaceIn('{{$guid}}'));
        }
      `,
      body: {
        provider: 'telr',
        mode: 'test',
        label: 'Telr test store',
        credentials: {
          storeId: '{{telrStoreIdToUse}}',
          authKey: '{{telrAuthKeyToUse}}',
          adviceSecret: '{{telrAdviceSecret}}',
        },
        priority: 30,
        supportedCurrencies: ['EGP', 'AED'],
      },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('one webhook URL per store, without a connection id', () => {
          pm.expect(body.webhookUrl.endsWith('/v1/webhooks/telr')).to.eql(true);
        });
        pm.environment.set('telrConnectionId', body.id);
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
      name: 'Preview routing (test, EGP)',
      operationId: 'previewClientAppRouting',
      description: 'What a new test EGP payment would try now: Kashier (priority 10), then the fake gateway (fallback). Telr is not a fallback, so it is not listed.',
      path: `${APP}/routing`,
      query: { mode: 'test', currency: 'EGP' },
      tests: `${expectStatus(200)}
        pm.test('kashier first, then the fake fallback, no telr', () => {
          const body = pm.response.json();
          pm.expect(body.error).to.eql(null);
          pm.expect(body.connections.map((c) => c.provider)).to.eql(['kashier', 'fake']);
        });
      `,
    }),
    request({
      name: 'Kill switch without naming yourself (expects 400)',
      operationId: 'setPaymentProviderStatus',
      description: 'A deployment-wide change must name the person (x-admin-actor).',
      method: 'PUT',
      path: '/v1/admin/providers/telr/status',
      body: { enabled: false, reason: 'Postman check' },
      tests: expectError(400, 'ADMIN_ACTOR_REQUIRED'),
    }),
    request({
      name: 'Switch Telr off (kill switch)',
      operationId: 'setPaymentProviderStatus',
      description: 'New payments of every app skip Telr from now on; old Telr payments keep working.',
      method: 'PUT',
      path: '/v1/admin/providers/telr/status',
      headers: { 'x-admin-actor': 'postman' },
      body: { enabled: false, reason: 'Postman check' },
      tests: `${expectStatus(200)}
        pm.test('telr is off, with the reason', () => {
          const body = pm.response.json();
          pm.expect(body.isEnabled).to.eql(false);
          pm.expect(body.reason).to.eql('Postman check');
        });
      `,
    }),
    request({
      name: 'List payment providers: Telr is off',
      operationId: 'listPaymentProviders',
      path: '/v1/admin/providers',
      tests: `${expectStatus(200)}
        pm.test('telr shows as switched off', () => {
          const telr = pm.response.json().items.find((p) => p.name === 'telr');
          pm.expect(telr.isEnabled).to.eql(false);
          pm.expect(telr.disabledReason).to.eql('Postman check');
        });
      `,
    }),
    request({
      name: 'Switch Telr on again',
      operationId: 'setPaymentProviderStatus',
      method: 'PUT',
      path: '/v1/admin/providers/telr/status',
      headers: { 'x-admin-actor': 'postman' },
      body: { enabled: true },
      tests: `${expectStatus(200)}
        pm.test('telr is on, and the reason is gone', () => {
          const body = pm.response.json();
          pm.expect(body.isEnabled).to.eql(true);
          pm.expect(body.reason).to.eql(null);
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

const IDEMPOTENCY = { 'Idempotency-Key': '{{idempotencyKey}}' };
const ONLY_WITH_FAKE = `
    if (pm.environment.get('paymentProvider') !== 'fake') {
      console.log('Skipped: only for paymentProvider = fake. With kashier, pay in the browser instead.');
      pm.execution.skipRequest();
    }
`;

/** Saves the ids of a payment response (create returns { payment }, the rest return the payment). */
const SAVE_PAYMENT = `
    const json = pm.response.json();
    const payment = json.payment || json;
    pm.environment.set('paymentId', payment.id);
    const pending = payment.attempts.find((attempt) => attempt.status === 'PENDING');
    if (pending) {
      pm.environment.set('attemptId', pending.id);
      if (pending.provider === 'kashier') {
        // The webhook simulator targets this real Kashier attempt.
        pm.environment.set('kashierOrderReference', pending.id);
      }
      pm.environment.set('checkoutUrl', pending.checkoutUrl);
      if (pending.checkoutUrl && pending.checkoutUrl.includes('/fake-gateway/sessions/')) {
        pm.environment.set('fakeSessionId', pending.checkoutUrl.split('/sessions/')[1]);
      }
    }
`;

const paymentRequestBody = (description, provider) => ({
  externalOrderId: '{{externalOrderId}}',
  amount: 10000,
  currency: 'EGP',
  customer: { email: 'customer@example.com', reference: 'postman-customer' },
  description,
  metadata: { source: 'postman' },
  returnUrl: 'https://example.com/orders/done',
  provider,
  language: 'en',
});

const NEW_ORDER_ID = `
    pm.environment.set('externalOrderId', 'postman-' + Date.now());
`;

const happyPathFolder = folder(
  '01 Happy path',
  'Create a payment, pay, then get the payment and see SUCCEEDED.\n\nWith paymentProvider = fake (default) everything runs automatically. With paymentProvider = kashier: run "Create payment", open checkoutUrl in the browser, pay with the Kashier test card, then run "Get payment after paying".',
  [
    request({
      name: 'Create payment',
      operationId: 'createPayment',
      description: 'Saves paymentId, attemptId and checkoutUrl. Open checkoutUrl in the browser to pay (Kashier).',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman happy path', '{{paymentProvider}}'),
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('is pending with a checkout URL', () => {
          pm.expect(body.status).to.eql('PENDING');
          pm.expect(body.checkoutUrl).to.be.a('string');
        });
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Replay create payment (same Idempotency-Key)',
      operationId: 'createPayment',
      description: 'Same key, same body: the first response comes back, no second payment.',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: `
        pm.environment.set('idempotencyKey', pm.environment.get('previousIdempotencyKey'));
      `,
      body: paymentRequestBody('Postman happy path', '{{paymentProvider}}'),
      tests: `${expectStatus(201)}
        pm.test('is a replay of the same payment', () => {
          pm.expect(pm.response.headers.get('idempotent-replayed')).to.eql('true');
          pm.expect(pm.response.json().paymentId).to.eql(pm.environment.get('paymentId'));
        });
      `,
    }),
    request({
      name: 'Get payment',
      operationId: 'getPayment',
      path: '/v1/payments/{{paymentId}}',
      tests: `${expectStatus(200)}
        pm.test('has one attempt and nothing refunded', () => {
          const body = pm.response.json();
          pm.expect(body.attempts.length).to.be.at.least(1);
          pm.expect(body.refundedAmount).to.eql(0);
        });
      `,
    }),
    request({
      name: 'Find payment by externalOrderId',
      operationId: 'findPaymentByExternalOrderId',
      path: '/v1/payments',
      query: { externalOrderId: '{{externalOrderId}}' },
      tests: `${expectStatus(200)}
        pm.test('is the same payment', () => {
          pm.expect(pm.response.json().id).to.eql(pm.environment.get('paymentId'));
        });
      `,
    }),
    request({
      name: 'Pay at the fake gateway',
      operationId: 'completeFakeCheckout',
      description: 'Plays the customer clicking Pay (fake gateway only).',
      method: 'POST',
      path: '/v1/testing/fake-gateway/sessions/{{fakeSessionId}}/complete',
      auth: NO_AUTH,
      prerequest: ONLY_WITH_FAKE,
      body: { outcome: 'success' },
      tests: `${expectStatus(200)}
        pm.test('fake session succeeded', () => {
          pm.expect(pm.response.json().status).to.eql('SUCCEEDED');
        });
      `,
    }),
    request({
      name: 'Customer returns from checkout',
      operationId: 'handleCheckoutReturn',
      description: 'What the browser does after paying. We check the real status, then redirect (303) to the returnUrl.',
      path: '/v1/checkout/return/{{attemptId}}',
      auth: NO_AUTH,
      followRedirects: false,
      prerequest: ONLY_WITH_FAKE,
      tests: `${expectStatus(303)}
        pm.test('redirects to the returnUrl with paymentId and status', () => {
          // The Postman sandbox has no URL class, so the redirect is checked as text.
          const location = pm.response.headers.get('location');
          pm.expect(location.startsWith('https://example.com/orders/done?')).to.eql(true);
          pm.expect(location).to.include('paymentId=' + pm.environment.get('paymentId'));
          pm.expect(location).to.include('status=SUCCEEDED');
        });
      `,
    }),
    request({
      name: 'Get payment after paying',
      operationId: 'getPayment',
      description: 'With Kashier: run this after paying in the browser (the webhook or the return page updates the status).',
      path: '/v1/payments/{{paymentId}}',
      tests: `${expectStatus(200)}
        const body = pm.response.json();
        if (pm.environment.get('paymentProvider') === 'fake') {
          pm.test('payment succeeded', () => {
            pm.expect(body.status).to.eql('SUCCEEDED');
            pm.expect(body.refundableAmount).to.eql(10000);
          });
        } else {
          console.log('Payment status: ' + body.status + '. Pay at ' + pm.environment.get('checkoutUrl') + ' and run this again.');
        }
      `,
    }),
    request({
      name: 'Client app receives the payment.succeeded webhook',
      operationId: 'listReceivedTestWebhooks',
      description:
        'Asks the test receiver what it got. The outbox relay sends every few seconds, so in a collection run this request repeats (up to 20 times, 1 second apart) until the webhook is there.',
      path: '/v1/testing/webhook-receiver/events',
      query: { paymentId: '{{paymentId}}', type: 'payment.succeeded' },
      prerequest: ONLY_WITH_FAKE,
      tests: `${expectStatus(200)}
        const items = pm.response.json().items;
        const tries = Number(pm.environment.get('webhookPollTries') || 0);
        if (items.length === 0 && tries < 20) {
          pm.environment.set('webhookPollTries', tries + 1);
          pm.execution.setNextRequest(pm.info.requestName);
          setTimeout(() => {}, 1000);
        } else {
          pm.environment.set('webhookPollTries', 0);
          pm.test('the webhook arrived with a valid signature', () => {
            pm.expect(items.length).to.eql(1);
            pm.expect(items[0].signatureValid).to.eql(true);
            pm.expect(items[0].body.data.status).to.eql('SUCCEEDED');
          });
          if (items.length > 0) pm.environment.set('webhookEventId', items[0].eventId);
        }
      `,
    }),
    request({
      name: 'Webhook events of the payment (admin)',
      operationId: 'listWebhookEvents',
      path: '/v1/admin/webhook-events',
      query: { paymentId: '{{paymentId}}', type: 'payment.succeeded' },
      auth: apiKeyAuth('x-admin-key', 'adminKey'),
      prerequest: ONLY_WITH_FAKE,
      tests: `${expectStatus(200)}
        pm.test('the event is DELIVERED after one try', () => {
          const event = pm.response.json().items[0];
          pm.expect(event.id).to.eql(pm.environment.get('webhookEventId'));
          pm.expect(event.status).to.eql('DELIVERED');
          pm.expect(event.attempts).to.eql(1);
        });
      `,
    }),
    request({
      name: 'Get webhook event with deliveries (admin)',
      operationId: 'getWebhookEvent',
      path: '/v1/admin/webhook-events/{{webhookEventId}}',
      auth: apiKeyAuth('x-admin-key', 'adminKey'),
      prerequest: ONLY_WITH_FAKE,
      tests: `${expectStatus(200)}
        pm.test('has one successful delivery', () => {
          const deliveries = pm.response.json().deliveries;
          pm.expect(deliveries.length).to.eql(1);
          pm.expect(deliveries[0].succeeded).to.eql(true);
          pm.expect(deliveries[0].responseStatus).to.eql(200);
        });
      `,
    }),
    request({
      name: 'Resend the webhook (admin)',
      operationId: 'resendWebhookEvent',
      description: 'Sends the same event again now (same id, new signature). Audit logged.',
      method: 'POST',
      path: '/v1/admin/webhook-events/{{webhookEventId}}/resend',
      auth: apiKeyAuth('x-admin-key', 'adminKey'),
      prerequest: ONLY_WITH_FAKE,
      tests: `${expectStatus(200)}
        pm.test('the resend worked', () => {
          const body = pm.response.json();
          pm.expect(body.delivery.succeeded).to.eql(true);
          pm.expect(body.delivery.isManualResend).to.eql(true);
          pm.expect(body.delivery.attemptNumber).to.eql(2);
          pm.expect(body.event.status).to.eql('DELIVERED');
        });
      `,
    }),
    request({
      name: 'Webhook deliveries of the demo app (admin)',
      operationId: 'listWebhookDeliveries',
      path: '/v1/admin/webhook-deliveries',
      query: { clientAppId: '{{clientAppId}}' },
      auth: apiKeyAuth('x-admin-key', 'adminKey'),
      tests: `${expectStatus(200)}
        pm.test('lists deliveries newest first', () => {
          const body = pm.response.json();
          pm.expect(body.items).to.be.an('array');
          if (body.items.length > 1) {
            pm.expect(body.items[0].createdAt >= body.items[1].createdAt).to.eql(true);
          }
        });
      `,
    }),
  ],
);

const failureFolder = folder(
  '02 Failure and retry',
  'Uses the fake gateway, so a decline can be produced on demand: create, decline, retry (new attempt, same payment), cancel. To see a real Kashier decline, pay a Kashier checkout with the test card and a declining expiry (see docs/TESTING.md).',
  [
    request({
      name: 'Create payment to decline',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman failure and retry', 'fake'),
      tests: `${expectStatus(201)}
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Decline at the fake gateway',
      operationId: 'completeFakeCheckout',
      method: 'POST',
      path: '/v1/testing/fake-gateway/sessions/{{fakeSessionId}}/complete',
      auth: NO_AUTH,
      body: { outcome: 'failure' },
      tests: expectStatus(200),
    }),
    request({
      name: 'Customer returns after the decline',
      operationId: 'handleCheckoutReturn',
      path: '/v1/checkout/return/{{attemptId}}',
      auth: NO_AUTH,
      followRedirects: false,
      tests: `${expectStatus(303)}
        pm.test('status in the redirect is FAILED', () => {
          pm.expect(pm.response.headers.get('location')).to.include('status=FAILED');
        });
      `,
    }),
    request({
      name: 'Retry payment',
      operationId: 'retryPayment',
      description: 'A new attempt with a new checkout, same paymentId.',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/retry',
      body: { provider: 'fake' },
      tests: `${expectStatus(200)}
        const body = pm.response.json();
        pm.test('pending again with a second attempt', () => {
          pm.expect(body.status).to.eql('PENDING');
          pm.expect(body.attempts.length).to.eql(2);
        });
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Cancel payment',
      operationId: 'cancelPayment',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/cancel',
      tests: `${expectStatus(200)}
        pm.test('payment is cancelled', () => {
          pm.expect(pm.response.json().status).to.eql('CANCELLED');
        });
      `,
    }),
    request({
      name: 'Cancel again (expects 409)',
      operationId: 'cancelPayment',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/cancel',
      tests: expectError(409, 'INVALID_STATUS_TRANSITION'),
    }),
  ],
);

/** Repeats the request (up to 20 times, 1 second apart) until the test receiver has `count` webhooks. */
const pollReceivedWebhooks = (count, check) => `${expectStatus(200)}
    const items = pm.response.json().items;
    const tries = Number(pm.environment.get('webhookPollTries') || 0);
    if (items.length < ${count} && tries < 20) {
      pm.environment.set('webhookPollTries', tries + 1);
      pm.execution.setNextRequest(pm.info.requestName);
      setTimeout(() => {}, 1000);
    } else {
      pm.environment.set('webhookPollTries', 0);
      ${check}
    }
`;

const refundsFolder = folder(
  '03 Refunds',
  'Pays a payment at the fake gateway, then: partial refund, replay with the same Idempotency-Key, too much (expects 422), the rest, once more (expects 409), and the payment.refunded webhooks. For a Kashier refund, see docs/TESTING.md.',
  [
    request({
      name: 'Create payment to refund',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman refunds', 'fake'),
      tests: `${expectStatus(201)}
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Pay it at the fake gateway',
      operationId: 'completeFakeCheckout',
      method: 'POST',
      path: '/v1/testing/fake-gateway/sessions/{{fakeSessionId}}/complete',
      auth: NO_AUTH,
      body: { outcome: 'success' },
      tests: expectStatus(200),
    }),
    request({
      name: 'Customer returns after paying',
      operationId: 'handleCheckoutReturn',
      path: '/v1/checkout/return/{{attemptId}}',
      auth: NO_AUTH,
      followRedirects: false,
      tests: `${expectStatus(303)}
        pm.test('status in the redirect is SUCCEEDED', () => {
          pm.expect(pm.response.headers.get('location')).to.include('status=SUCCEEDED');
        });
      `,
    }),
    request({
      name: 'Partial refund',
      operationId: 'createRefund',
      description: 'Refunds 25.00 of 100.00. Saves refundId.',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/refunds',
      headers: IDEMPOTENCY,
      body: { amount: 2500, reason: 'Customer returned one item' },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('refund succeeded, payment partially refunded', () => {
          pm.expect(body.status).to.eql('SUCCEEDED');
          pm.expect(body.refund.amount).to.eql(2500);
          pm.expect(body.payment.status).to.eql('PARTIALLY_REFUNDED');
          pm.expect(body.payment.refundableAmount).to.eql(7500);
        });
        pm.environment.set('refundId', body.refundId);
      `,
    }),
    request({
      name: 'Replay partial refund (same Idempotency-Key)',
      operationId: 'createRefund',
      description: 'Same key, same body: the first answer comes back and no second refund is made.',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/refunds',
      headers: IDEMPOTENCY,
      prerequest: `
        pm.environment.set('idempotencyKey', pm.environment.get('previousIdempotencyKey'));
      `,
      body: { amount: 2500, reason: 'Customer returned one item' },
      tests: `${expectStatus(201)}
        pm.test('is a replay of the same refund', () => {
          pm.expect(pm.response.headers.get('idempotent-replayed')).to.eql('true');
          pm.expect(pm.response.json().refundId).to.eql(pm.environment.get('refundId'));
        });
      `,
    }),
    request({
      name: 'Get refund',
      operationId: 'getRefund',
      path: '/v1/payments/{{paymentId}}/refunds/{{refundId}}',
      tests: `${expectStatus(200)}
        pm.test('is the partial refund', () => {
          const body = pm.response.json();
          pm.expect(body.id).to.eql(pm.environment.get('refundId'));
          pm.expect(body.status).to.eql('SUCCEEDED');
        });
      `,
    }),
    request({
      name: 'Refund more than is left (expects 422)',
      operationId: 'createRefund',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/refunds',
      headers: IDEMPOTENCY,
      body: { amount: 9000 },
      tests: expectError(422, 'REFUND_EXCEEDS_REFUNDABLE'),
    }),
    request({
      name: 'Refund the rest',
      operationId: 'createRefund',
      description: 'No amount: refunds everything still refundable.',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/refunds',
      headers: IDEMPOTENCY,
      body: { reason: 'Booking cancelled' },
      tests: `${expectStatus(201)}
        pm.test('payment fully refunded', () => {
          const body = pm.response.json();
          pm.expect(body.refund.amount).to.eql(7500);
          pm.expect(body.payment.status).to.eql('REFUNDED');
          pm.expect(body.payment.refundedAmount).to.eql(10000);
        });
      `,
    }),
    request({
      name: 'Refund again (expects 409)',
      operationId: 'createRefund',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/refunds',
      headers: IDEMPOTENCY,
      body: { amount: 100 },
      tests: expectError(409, 'PAYMENT_NOT_REFUNDABLE'),
    }),
    request({
      name: 'Client app receives both payment.refunded webhooks',
      operationId: 'listReceivedTestWebhooks',
      path: '/v1/testing/webhook-receiver/events',
      query: { paymentId: '{{paymentId}}', type: 'payment.refunded' },
      tests: pollReceivedWebhooks(
        2,
        `pm.test('two signed refund webhooks arrived', () => {
          pm.expect(items.length).to.eql(2);
          pm.expect(items.every((item) => item.signatureValid)).to.eql(true);
        });`,
      ),
    }),
  ],
);

const ADMIN_AUTH = apiKeyAuth('x-admin-key', 'adminKey');
const REFUND_APP_AUTH = apiKeyAuth('x-api-key', 'refundAppApiKey');

const adminPaymentsFolder = folder(
  '06 Admin: payments, review, pending refunds',
  'Admin views of payments across client apps.\n\nReview: a payment paid with the wrong amount goes to REQUIRES_REVIEW; an admin resolves it with a note.\n\nPending refund: a second client app whose fake gateway leaves refunds pending; an admin settles the refund after "checking the gateway".',
  [
    request({
      name: 'Create payment to review',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      auth: CLIENT_AUTH,
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman review', 'fake'),
      tests: `${expectStatus(201)}
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Pay half at the fake gateway',
      operationId: 'completeFakeCheckout',
      description: 'The fake customer pays 50.00 of 100.00: the amount check sends the payment to review.',
      method: 'POST',
      path: '/v1/testing/fake-gateway/sessions/{{fakeSessionId}}/complete',
      auth: NO_AUTH,
      body: { outcome: 'success', paidAmountMinor: 5000 },
      tests: expectStatus(200),
    }),
    request({
      name: 'Customer returns (payment in review)',
      operationId: 'handleCheckoutReturn',
      path: '/v1/checkout/return/{{attemptId}}',
      auth: NO_AUTH,
      followRedirects: false,
      tests: `${expectStatus(303)}
        pm.test('status in the redirect is REQUIRES_REVIEW', () => {
          pm.expect(pm.response.headers.get('location')).to.include('status=REQUIRES_REVIEW');
        });
      `,
    }),
    request({
      name: 'Payments waiting for review',
      operationId: 'adminListPayments',
      path: '/v1/admin/payments',
      query: { clientAppId: '{{clientAppId}}', status: 'REQUIRES_REVIEW' },
      tests: `${expectStatus(200)}
        pm.test('lists the payment in review', () => {
          const ids = pm.response.json().items.map((payment) => payment.id);
          pm.expect(ids).to.include(pm.environment.get('paymentId'));
        });
      `,
    }),
    request({
      name: 'Get payment (admin view)',
      operationId: 'adminGetPayment',
      path: '/v1/admin/payments/{{paymentId}}',
      tests: `${expectStatus(200)}
        pm.test('shows why, the client app and the gateway references', () => {
          const body = pm.response.json();
          pm.expect(body.status).to.eql('REQUIRES_REVIEW');
          pm.expect(body.reviewReason).to.be.a('string');
          pm.expect(body.clientAppId).to.eql(pm.environment.get('clientAppId'));
          pm.expect(body.attempts[0].providerSessionId).to.be.a('string');
        });
      `,
    }),
    request({
      name: 'Resolve review without a note (expects 400)',
      operationId: 'resolvePaymentReview',
      method: 'POST',
      path: '/v1/admin/payments/{{paymentId}}/resolve-review',
      body: { target: 'SUCCEEDED' },
      tests: expectError(400, 'VALIDATION_FAILED'),
    }),
    request({
      name: 'Resolve review: keep the payment',
      operationId: 'resolvePaymentReview',
      method: 'POST',
      path: '/v1/admin/payments/{{paymentId}}/resolve-review',
      headers: { 'x-admin-actor': 'postman' },
      body: { target: 'SUCCEEDED', note: 'Customer paid the rest in cash' },
      tests: `${expectStatus(200)}
        pm.test('payment succeeded', () => {
          pm.expect(pm.response.json().status).to.eql('SUCCEEDED');
        });
      `,
    }),
    request({
      name: 'Resolve review again (expects 409)',
      operationId: 'resolvePaymentReview',
      method: 'POST',
      path: '/v1/admin/payments/{{paymentId}}/resolve-review',
      body: { target: 'CANCELLED', note: 'second decision' },
      tests: expectError(409, 'PAYMENT_NOT_IN_REVIEW'),
    }),
    request({
      name: 'Audit log of the review',
      operationId: 'listAuditLogs',
      path: '/v1/admin/audit-logs',
      query: { entityType: 'payment', entityId: '{{paymentId}}' },
      tests: `${expectStatus(200)}
        pm.test('has the resolution with the note', () => {
          const entry = pm.response.json().items[0];
          pm.expect(entry.action).to.eql('payment.review_resolved');
          pm.expect(entry.actor).to.eql('admin:postman');
          pm.expect(entry.after.note).to.eql('Customer paid the rest in cash');
        });
      `,
    }),
    request({
      name: 'Create app whose refunds stay pending',
      operationId: 'createClientApp',
      method: 'POST',
      path: ADMIN_APPS,
      body: {
        name: 'Postman pending refunds {{$timestamp}}',
        initialApiKeyMode: 'test',
        returnOrigins: ['https://example.com'],
      },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.environment.set('refundAppId', body.clientApp.id);
        pm.environment.set('refundAppApiKey', body.apiKey.key);
      `,
    }),
    request({
      name: 'Add fake connection that leaves refunds pending',
      operationId: 'createGatewayConnection',
      method: 'POST',
      path: `${ADMIN_APPS}/{{refundAppId}}/gateway-connections`,
      body: { provider: 'fake', mode: 'test', credentials: { refunds: 'pending' } },
      tests: expectStatus(201),
    }),
    request({
      name: 'Create payment (pending refunds app)',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      auth: REFUND_APP_AUTH,
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman pending refund', 'fake'),
      tests: `${expectStatus(201)}
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Pay it (pending refunds app)',
      operationId: 'completeFakeCheckout',
      method: 'POST',
      path: '/v1/testing/fake-gateway/sessions/{{fakeSessionId}}/complete',
      auth: NO_AUTH,
      body: { outcome: 'success' },
      tests: expectStatus(200),
    }),
    request({
      name: 'Customer returns (pending refunds app)',
      operationId: 'handleCheckoutReturn',
      path: '/v1/checkout/return/{{attemptId}}',
      auth: NO_AUTH,
      followRedirects: false,
      tests: expectStatus(303),
    }),
    request({
      name: 'Refund that stays pending',
      operationId: 'createRefund',
      method: 'POST',
      path: '/v1/payments/{{paymentId}}/refunds',
      auth: REFUND_APP_AUTH,
      headers: IDEMPOTENCY,
      body: { reason: 'Customer cancelled' },
      tests: `${expectStatus(201)}
        const body = pm.response.json();
        pm.test('refund is PENDING and the amount stays reserved', () => {
          pm.expect(body.status).to.eql('PENDING');
          pm.expect(body.payment.refundableAmount).to.eql(0);
        });
        pm.environment.set('pendingRefundId', body.refundId);
      `,
    }),
    request({
      name: 'Payments with a pending refund',
      operationId: 'adminListPayments',
      path: '/v1/admin/payments',
      query: { clientAppId: '{{refundAppId}}', hasPendingRefund: 'true' },
      tests: `${expectStatus(200)}
        pm.test('lists the payment', () => {
          const ids = pm.response.json().items.map((payment) => payment.id);
          pm.expect(ids).to.eql([pm.environment.get('paymentId')]);
        });
      `,
    }),
    request({
      name: 'Settle the pending refund',
      operationId: 'resolvePendingRefund',
      description: 'After checking the gateway dashboard. The fake gateway already gave a refund id, so none is typed in.',
      method: 'POST',
      path: '/v1/admin/payments/{{paymentId}}/refunds/{{pendingRefundId}}/resolve',
      headers: { 'x-admin-actor': 'postman' },
      body: { outcome: 'SUCCEEDED', note: 'Shows as refunded at the gateway' },
      tests: `${expectStatus(200)}
        pm.test('refund succeeded, payment refunded', () => {
          const body = pm.response.json();
          pm.expect(body.status).to.eql('REFUNDED');
          pm.expect(body.refunds[0].status).to.eql('SUCCEEDED');
          pm.expect(body.refunds[0].providerRefundId).to.be.a('string');
        });
      `,
    }),
    request({
      name: 'Settle it again (expects 409)',
      operationId: 'resolvePendingRefund',
      method: 'POST',
      path: '/v1/admin/payments/{{paymentId}}/refunds/{{pendingRefundId}}/resolve',
      body: { outcome: 'FAILED', note: 'second decision' },
      tests: expectError(409, 'REFUND_NOT_PENDING'),
    }),
  ],
  ADMIN_AUTH,
);

const BUILD_KASHIER_WEBHOOK = `
    // Builds and signs a webhook exactly like Kashier (docs: Webhooks, "How the signature is computed").
    const env = pm.environment;
    // Not "data": that name is taken by a Postman sandbox global (iteration data).
    const fields = {
      amount: 100,
      channel: 'online | e-commerce',
      currency: 'EGP',
      kashierOrderId: pm.variables.replaceIn('{{$guid}}'),
      // A real Kashier attempt if "01 Happy path" ran with paymentProvider = kashier, else an unknown order.
      merchantOrderId: env.get('kashierOrderReference') || 'postman-unknown-' + pm.variables.replaceIn('{{$guid}}'),
      method: 'card',
      orderReference: 'TEST-ORD-POSTMAN',
      status: 'SUCCESS',
      transactionId: 'TX-' + pm.variables.replaceIn('{{$guid}}'),
      transactionResponseCode: '00',
    };
    fields.signatureKeys = Object.keys(fields);
    // 1. sort the keys, 2. URL-encode only the values (strict, like the query-string package),
    // 3. join key=value with &, 4. HMAC-SHA256 with the Payment API Key, hex.
    const strictEncode = (value) =>
      encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const payload = fields.signatureKeys
      .slice()
      .sort()
      .map((key) => key + '=' + strictEncode(String(fields[key])))
      .join('&');
    const signature = CryptoJS.HmacSHA256(payload, env.get('kashierPaymentApiKey')).toString(CryptoJS.enc.Hex);
    env.set('webhookBody', JSON.stringify({ event: 'pay', data: fields }));
    env.set('webhookSignature', signature);
`;

const BUILD_TELR_ADVICE = `
    const env = pm.environment;
    // A Transaction Advice like Telr's. telrCartId: the attempt id of a real Telr test payment,
    // if you made one; otherwise an unknown cart (the service then answers 404).
    const advice = {
      tran_store: env.get('telrStoreIdToUse') || '1',
      tran_type: 'sale',
      tran_class: 'ecom',
      tran_test: '1',
      tran_ref: String(Date.now()).slice(-12),
      tran_currency: 'EGP',
      tran_amount: '100.00',
      tran_cartid: env.get('telrCartId') || 'postman-unknown-' + pm.variables.replaceIn('{{$guid}}'),
      tran_desc: 'Postman advice',
      tran_status: 'A',
      tran_authcode: '123456',
      tran_authmessage: 'Authorised',
    };
    // tran_check: SHA1 of the advice secret and 14 fields joined with ":" (docs.telr.com, webhook).
    const signed = ['tran_store', 'tran_type', 'tran_class', 'tran_test', 'tran_ref', 'tran_prevref',
      'tran_firstref', 'tran_currency', 'tran_amount', 'tran_cartid', 'tran_desc', 'tran_status',
      'tran_authcode', 'tran_authmessage'];
    const text = [env.get('telrAdviceSecret'), ...signed.map((name) => advice[name] || '')].join(':');
    advice.tran_check = CryptoJS.SHA1(text).toString(CryptoJS.enc.Hex);
    env.set('telrAdviceBody', JSON.stringify(advice));
`;

const webhookFolder = folder(
  '04 Webhook simulator',
  'Sends fake gateway webhooks to our own endpoints. Kashier: signed exactly like Kashier does with kashierPaymentApiKey (the Payment API Key of the Kashier connection from 00 Setup). Valid signature (200), the same event again (409), broken signature (401). Lets you test webhooks without ngrok. If 01 Happy path ran with paymentProvider = kashier, the webhook targets that real attempt, and the service double checks with Kashier before changing anything. Telr: a Transaction Advice signed with telrAdviceSecret (tran_check, SHA1).',
  [
    request({
      name: 'Kashier webhook with a valid signature',
      operationId: 'receiveProviderWebhook',
      method: 'POST',
      path: '/v1/webhooks/kashier/{{kashierConnectionId}}',
      headers: { 'x-kashier-signature': '{{webhookSignature}}' },
      prerequest: BUILD_KASHIER_WEBHOOK,
      body: '{{webhookBody}}',
      tests: `${expectStatus(200)}
        pm.test('no response body (Kashier discards it)', () => {
          pm.expect(pm.response.text()).to.eql('');
        });
      `,
    }),
    request({
      name: 'Same webhook again (duplicate)',
      operationId: 'receiveProviderWebhook',
      description: 'Same transactionId and status: already handled, so 409 (Kashier treats 409 as acknowledged).',
      method: 'POST',
      path: '/v1/webhooks/kashier/{{kashierConnectionId}}',
      headers: { 'x-kashier-signature': '{{webhookSignature}}' },
      body: '{{webhookBody}}',
      tests: expectError(409, 'WEBHOOK_ALREADY_PROCESSED'),
    }),
    request({
      name: 'Webhook with a broken signature',
      operationId: 'receiveProviderWebhook',
      description: 'A changed signature must be rejected and change nothing.',
      method: 'POST',
      path: '/v1/webhooks/kashier/{{kashierConnectionId}}',
      headers: { 'x-kashier-signature': '{{brokenSignature}}' },
      prerequest: `${BUILD_KASHIER_WEBHOOK}
        const good = pm.environment.get('webhookSignature');
        pm.environment.set('brokenSignature', (good[0] === 'a' ? 'b' : 'a') + good.slice(1));
      `,
      body: '{{webhookBody}}',
      tests: expectError(401, 'INVALID_WEBHOOK_SIGNATURE'),
    }),
    request({
      name: 'Telr Transaction Advice',
      operationId: 'receiveProviderAccountWebhook',
      description:
        'One URL per Telr store: the cart id in the body leads to the attempt, whose connection checks tran_check. Sent as JSON here (Telr may also send a form; both are accepted). Without telrCartId the cart is unknown: 404. Set telrCartId to the attempt id of a real Telr test payment to see 200 (the service then double checks with Telr).',
      method: 'POST',
      path: '/v1/webhooks/telr',
      prerequest: BUILD_TELR_ADVICE,
      body: '{{telrAdviceBody}}',
      tests: `
        if (pm.environment.get('telrCartId')) {
          ${expectStatus(200)}
        } else {
          ${expectError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND')}
        }
      `,
    }),
  ],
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
    request({
      name: 'Create payment without Idempotency-Key',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman security check', 'fake'),
      tests: expectError(400, 'IDEMPOTENCY_KEY_REQUIRED'),
    }),
    request({
      name: 'Create payment (for the next checks)',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: paymentRequestBody('Postman security check', 'fake'),
      tests: `${expectStatus(201)}
        ${SAVE_PAYMENT}
      `,
    }),
    request({
      name: 'Same Idempotency-Key, different body',
      operationId: 'createPayment',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: `
        pm.environment.set('idempotencyKey', pm.environment.get('previousIdempotencyKey'));
      `,
      body: { ...paymentRequestBody('Postman security check', 'fake'), amount: 999 },
      tests: expectError(422, 'IDEMPOTENCY_KEY_REUSED'),
    }),
    request({
      name: 'Second payment for the same order',
      operationId: 'createPayment',
      description: 'One payment per externalOrderId per client app.',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      body: paymentRequestBody('Postman security check', 'fake'),
      tests: expectError(409, 'DUPLICATE_EXTERNAL_ORDER_ID'),
    }),
    request({
      name: 'returnUrl outside the allowlist',
      operationId: 'createPayment',
      description: 'Blocks open redirects.',
      method: 'POST',
      path: '/v1/payments',
      headers: IDEMPOTENCY,
      prerequest: NEW_ORDER_ID,
      body: {
        ...paymentRequestBody('Postman security check', 'fake'),
        returnUrl: 'https://evil.example.net/steal',
      },
      tests: expectError(422, 'RETURN_URL_NOT_ALLOWED'),
    }),
    request({
      name: 'Create app B (admin)',
      operationId: 'createClientApp',
      method: 'POST',
      path: ADMIN_APPS,
      auth: apiKeyAuth('x-admin-key', 'adminKey'),
      body: { name: 'Postman app B {{$timestamp}}' },
      tests: `${expectStatus(201)}
        pm.environment.set('otherApiKey', pm.response.json().apiKey.key);
      `,
    }),
    request({
      name: "App B reads app A's payment (expects 404)",
      operationId: 'getPayment',
      description: 'Tenant isolation: another app\'s payment simply does not exist for you.',
      path: '/v1/payments/{{paymentId}}',
      auth: apiKeyAuth('x-api-key', 'otherApiKey'),
      tests: expectError(404, 'PAYMENT_NOT_FOUND'),
    }),
    request({
      name: "App B lists received webhooks (sees none of app A's)",
      operationId: 'listReceivedTestWebhooks',
      path: '/v1/testing/webhook-receiver/events',
      query: { paymentId: '{{paymentId}}' },
      auth: apiKeyAuth('x-api-key', 'otherApiKey'),
      tests: `${expectStatus(200)}
        pm.test('is empty', () => {
          pm.expect(pm.response.json().items).to.eql([]);
        });
      `,
    }),
    request({
      name: 'Responses carry rate limit headers',
      operationId: 'getCurrentClientApp',
      description: 'Every request is counted per API key (or per IP without a key). Over the limit: 429 TOO_MANY_REQUESTS with retry-after.',
      path: '/v1/client-app',
      auth: CLIENT_AUTH,
      tests: `${expectStatus(200)}
        pm.test('has x-ratelimit-limit and x-ratelimit-remaining', () => {
          const limit = Number(pm.response.headers.get('x-ratelimit-limit'));
          const remaining = Number(pm.response.headers.get('x-ratelimit-remaining'));
          pm.expect(limit).to.be.above(0);
          pm.expect(remaining).to.be.within(0, limit - 1);
        });
      `,
    }),
    request({
      name: 'Unsigned webhook to the test receiver (expects 401)',
      operationId: 'receiveTestWebhook',
      description: 'The test receiver checks signatures like a real client app should.',
      method: 'POST',
      path: '/v1/testing/webhook-receiver/{{clientAppId}}',
      auth: NO_AUTH,
      body: { id: 'forged', type: 'payment.succeeded', data: {} },
      tests: expectError(401, 'INVALID_WEBHOOK_SIGNATURE'),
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
    adminPaymentsFolder,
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
  'otherApiKey',
  'kashierPaymentApiKey',
  'kashierSecretKey',
  'kashierMerchantId',
  'telrAuthKey',
  'telrAdviceSecret',
  'telrAuthKeyToUse',
  'webhookSigningSecret',
  'refundAppApiKey',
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
  ['telrStoreId', ''],
  ['telrStoreIdToUse', ''],
  ['telrConnectionId', ''],
  ['telrCartId', ''],
  ['telrAdviceBody', ''],
  ['kashierMerchantIdToUse', ''],
  ['externalOrderId', ''],
  ['paymentId', ''],
  ['attemptId', ''],
  ['checkoutUrl', ''],
  ['fakeSessionId', ''],
  ['kashierOrderReference', ''],
  ['webhookBody', ''],
  ['webhookSignature', ''],
  ['brokenSignature', ''],
  ['webhookEventId', ''],
  ['webhookPollTries', '0'],
  ['refundId', ''],
  ['refundAppId', ''],
  ['pendingRefundId', ''],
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
