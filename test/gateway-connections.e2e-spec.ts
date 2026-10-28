import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { CredentialsCipher } from '../src/modules/gateways/application/credentials-cipher.js';
import { GatewayConnectionRepository } from '../src/modules/gateways/application/gateway-connection.repository.js';
import { GatewaySelector } from '../src/modules/gateways/application/gateway-selector.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTestClientApp, TEST_ADMIN_KEY } from './utils/admin.js';

const KASHIER_CREDENTIALS = {
  secretKey: 'e2e-secret-key-PLAINTEXT',
  apiKey: 'e2e-payment-api-key-PLAINTEXT',
  merchantId: 'MID-123-456',
};

describe('gateway connections', () => {
  let app: NestExpressApplication;
  const admin = { 'x-admin-key': TEST_ADMIN_KEY };
  const http = () => request(app.getHttpServer());
  const connectionsPath = (clientAppId: string) =>
    `/v1/admin/client-apps/${clientAppId}/gateway-connections`;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  // Not async: it returns the supertest request, so callers can chain .expect().
  function addConnection(clientAppId: string, body: Record<string, unknown>) {
    return http().post(connectionsPath(clientAppId)).set(admin).send(body);
  }

  it('lists the available providers with their credential fields', async () => {
    const response = await http()
      .get('/v1/admin/providers')
      .set(admin)
      .expect(200);

    const kashier = response.body.items.find(
      (p: { name: string }) => p.name === 'kashier',
    );
    expect(kashier).toMatchObject({
      currencies: ['EGP', 'USD', 'GBP', 'EUR'],
      credentialFields: ['secretKey', 'apiKey', 'merchantId'],
    });
    expect(response.body.items.map((p: { name: string }) => p.name)).toContain(
      'fake',
    );
  });

  it('stores credentials encrypted and never returns them', async () => {
    const { clientAppId } = await createTestClientApp(app);

    const created = await addConnection(clientAppId, {
      provider: 'kashier',
      mode: 'test',
      credentials: KASHIER_CREDENTIALS,
      supportedCurrencies: ['EGP'],
    }).expect(201);

    expect(created.body).toMatchObject({
      provider: 'kashier',
      mode: 'test',
      credentialsConfigured: true,
      supportedCurrencies: ['EGP'],
      webhookUrl: `http://localhost:8086/v1/webhooks/kashier/${created.body.id}`,
    });
    expect(JSON.stringify(created.body)).not.toContain('PLAINTEXT');

    const row = await app
      .get(PrismaService)
      .gatewayConnection.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(JSON.stringify(row)).not.toContain('PLAINTEXT');

    const stored = await app
      .get(GatewayConnectionRepository)
      .findById(created.body.id);
    expect(
      app.get(CredentialsCipher).decrypt(created.body.id, stored!.credentials),
    ).toEqual(KASHIER_CREDENTIALS);

    const audit = await http()
      .get('/v1/admin/audit-logs')
      .query({ entityType: 'gateway_connection', entityId: created.body.id })
      .set(admin)
      .expect(200);
    expect(audit.body.items).toHaveLength(1);
    expect(JSON.stringify(audit.body)).not.toContain('PLAINTEXT');
  });

  it('cannot decrypt credentials copied to another connection (bound to the record id)', async () => {
    const { clientAppId } = await createTestClientApp(app);
    const first = await addConnection(clientAppId, {
      provider: 'kashier',
      mode: 'test',
      credentials: KASHIER_CREDENTIALS,
    }).expect(201);
    const second = await addConnection(clientAppId, {
      provider: 'fake',
      mode: 'test',
      credentials: {},
    }).expect(201);

    const stored = await app
      .get(GatewayConnectionRepository)
      .findById(first.body.id);
    expect(() =>
      app.get(CredentialsCipher).decrypt(second.body.id, stored!.credentials),
    ).toThrow();
  });

  it('rejects bad credentials, unknown providers and unsupported currencies', async () => {
    const { clientAppId } = await createTestClientApp(app);

    const badCredentials = await addConnection(clientAppId, {
      provider: 'kashier',
      mode: 'test',
      credentials: {
        ...KASHIER_CREDENTIALS,
        merchantId: 'not-a-mid-PLAINTEXT',
      },
    }).expect(422);
    expect(badCredentials.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(JSON.stringify(badCredentials.body)).not.toContain('PLAINTEXT');

    const unknown = await addConnection(clientAppId, {
      provider: 'paymob',
      mode: 'test',
      credentials: {},
    }).expect(422);
    expect(unknown.body.error.code).toBe('UNKNOWN_PROVIDER');

    const currency = await addConnection(clientAppId, {
      provider: 'kashier',
      mode: 'test',
      credentials: KASHIER_CREDENTIALS,
      supportedCurrencies: ['JPY'],
    }).expect(422);
    expect(currency.body.error.code).toBe('CURRENCY_NOT_SUPPORTED_BY_PROVIDER');
  });

  it('updates routing and credentials, and keeps another app out', async () => {
    const owner = await createTestClientApp(app);
    const stranger = await createTestClientApp(app);
    const created = await addConnection(owner.clientAppId, {
      provider: 'kashier',
      mode: 'test',
      credentials: KASHIER_CREDENTIALS,
    }).expect(201);
    const path = `${connectionsPath(owner.clientAppId)}/${created.body.id}`;

    const updated = await http()
      .patch(path)
      .set(admin)
      .send({
        priority: 3,
        isFallback: true,
        credentials: { ...KASHIER_CREDENTIALS, secretKey: 'rotated-secret' },
      })
      .expect(200);
    expect(updated.body).toMatchObject({ priority: 3, isFallback: true });

    const stored = await app
      .get(GatewayConnectionRepository)
      .findById(created.body.id);
    expect(
      app.get(CredentialsCipher).decrypt(created.body.id, stored!.credentials)
        .secretKey,
    ).toBe('rotated-secret');

    await http()
      .get(`${connectionsPath(stranger.clientAppId)}/${created.body.id}`)
      .set(admin)
      .expect(404);
  });

  it('deletes an unused connection', async () => {
    const { clientAppId } = await createTestClientApp(app);
    const created = await addConnection(clientAppId, {
      provider: 'fake',
      mode: 'test',
      credentials: {},
    }).expect(201);
    const path = `${connectionsPath(clientAppId)}/${created.body.id}`;

    await http().delete(path).set(admin).expect(204);
    await http().get(path).set(admin).expect(404);
  });

  describe('GatewaySelector', () => {
    it('follows priority, fallback, mode and the requested provider', async () => {
      const { clientAppId } = await createTestClientApp(app);
      const kashier = await addConnection(clientAppId, {
        provider: 'kashier',
        mode: 'test',
        credentials: KASHIER_CREDENTIALS,
        priority: 10,
      }).expect(201);
      const fakeFallback = await addConnection(clientAppId, {
        provider: 'fake',
        mode: 'test',
        credentials: {},
        priority: 20,
        isFallback: true,
      }).expect(201);
      await addConnection(clientAppId, {
        provider: 'fake',
        mode: 'live',
        credentials: {},
        priority: 1,
      }).expect(201);
      const selector = app.get(GatewaySelector);

      const automatic = await selector.select({
        clientAppId,
        mode: 'test',
        currency: 'EGP',
        needsConnectedAccount: false,
      });
      expect(automatic.map((c) => c.id)).toEqual([
        kashier.body.id,
        fakeFallback.body.id,
      ]);

      const requested = await selector.select({
        clientAppId,
        mode: 'test',
        currency: 'EGP',
        requestedProvider: 'fake',
        needsConnectedAccount: false,
      });
      expect(requested.map((c) => c.id)).toEqual([fakeFallback.body.id]);

      // Switching gateway is a data change: disable Kashier, fake becomes primary.
      await http()
        .patch(`${connectionsPath(clientAppId)}/${kashier.body.id}`)
        .set(admin)
        .send({ isEnabled: false })
        .expect(200);
      const switched = await selector.select({
        clientAppId,
        mode: 'test',
        currency: 'EGP',
        needsConnectedAccount: false,
      });
      expect(switched.map((c) => c.id)).toEqual([fakeFallback.body.id]);
    });
  });
});
