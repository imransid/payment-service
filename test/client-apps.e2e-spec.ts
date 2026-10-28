import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/create-test-app.js';
import { createTestClientApp, TEST_ADMIN_KEY } from './utils/admin.js';

describe('client apps, API keys and admin auth', () => {
  let app: NestExpressApplication;
  const admin = () => ({ 'x-admin-key': TEST_ADMIN_KEY });

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const whoAmI = (apiKey: string) =>
    http().get('/v1/client-app').set('x-api-key', apiKey);

  describe('admin key', () => {
    it('rejects a missing, wrong or client API key with the same 401', async () => {
      const { apiKey } = await createTestClientApp(app);

      for (const headers of [
        {},
        { 'x-admin-key': 'wrong-admin-key' },
        { 'x-admin-key': apiKey },
        { 'x-api-key': apiKey },
      ]) {
        const response = await http().get('/v1/admin/client-apps').set(headers);
        expect(response.status).toBe(401);
        expect(response.body.error).toEqual({
          code: 'UNAUTHORIZED',
          message: 'Missing or invalid admin key',
        });
      }
    });

    it('accepts the admin key', async () => {
      await http().get('/v1/admin/client-apps').set(admin()).expect(200);
    });
  });

  describe('create and read', () => {
    it('shows the full key once, then only its prefix', async () => {
      const created = await http()
        .post('/v1/admin/client-apps')
        .set(admin())
        .send({
          name: 'Go Style e2e',
          returnOrigins: ['https://Shop.Example.com/'],
        })
        .expect(201);

      const { clientApp, apiKey } = created.body;
      expect(apiKey.key).toMatch(/^psk_test_[a-z0-9]{12}_/);
      expect(apiKey.key.startsWith(apiKey.prefix)).toBe(true);
      expect(apiKey.status).toBe('active');
      expect(
        clientApp.returnOrigins.map((o: { origin: string }) => o.origin),
      ).toEqual(['https://shop.example.com']);

      const fetched = await http()
        .get(`/v1/admin/client-apps/${clientApp.id}`)
        .set(admin())
        .expect(200);
      const text = JSON.stringify(fetched.body);
      expect(text).not.toContain(apiKey.key);
      expect(text).not.toMatch(/keyHash|"key"/);
      expect(fetched.body.apiKeys[0].prefix).toBe(apiKey.prefix);
    });

    it('lets the new key identify its app (who am I)', async () => {
      const { clientAppId, apiKey } = await createTestClientApp(app);

      const response = await whoAmI(apiKey).expect(200);

      expect(response.body).toEqual({
        id: clientAppId,
        name: expect.any(String),
        mode: 'test',
        returnOrigins: ['https://shop.example.com'],
      });
    });

    it('rejects client requests without a key, with a wrong key or a malformed key', async () => {
      const { apiKey } = await createTestClientApp(app);
      const wrongSecret = `${apiKey.slice(0, -4)}AAAA`;

      for (const headers of [
        {},
        { 'x-api-key': wrongSecret },
        { 'x-api-key': 'not-a-key' },
        { 'x-admin-key': TEST_ADMIN_KEY },
      ]) {
        const response = await http().get('/v1/client-app').set(headers);
        expect(response.status).toBe(401);
        expect(response.body.error.message).toBe('Missing or invalid API key');
      }
    });

    it('rejects unknown fields and bad ids with 400', async () => {
      const unknownField = await http()
        .post('/v1/admin/client-apps')
        .set(admin())
        .send({ name: 'x', colour: 'blue' })
        .expect(400);
      expect(unknownField.body.error.code).toBe('VALIDATION_FAILED');

      await http()
        .get('/v1/admin/client-apps/not-a-uuid')
        .set(admin())
        .expect(400);
    });

    it('returns 404 for an unknown client app', async () => {
      const response = await http()
        .get('/v1/admin/client-apps/00000000-0000-4000-8000-000000000000')
        .set(admin())
        .expect(404);
      expect(response.body.error.code).toBe('CLIENT_APP_NOT_FOUND');
    });
  });

  describe('disable', () => {
    it('stops all keys of a disabled app, and enabling brings them back', async () => {
      const { clientAppId, apiKey } = await createTestClientApp(app);
      const path = `/v1/admin/client-apps/${clientAppId}`;

      await http()
        .patch(path)
        .set(admin())
        .send({ isActive: false })
        .expect(200);
      await whoAmI(apiKey).expect(401);

      await http()
        .patch(path)
        .set(admin())
        .send({ isActive: true })
        .expect(200);
      await whoAmI(apiKey).expect(200);
    });
  });

  describe('issue, rotate and revoke keys', () => {
    it('allows two usable keys per mode, not three', async () => {
      const { clientAppId } = await createTestClientApp(app);
      const path = `/v1/admin/client-apps/${clientAppId}/api-keys`;

      const second = await http()
        .post(path)
        .set(admin())
        .send({ mode: 'test' })
        .expect(201);
      await whoAmI(second.body.key).expect(200);

      const third = await http()
        .post(path)
        .set(admin())
        .send({ mode: 'test' })
        .expect(409);
      expect(third.body.error.code).toBe('TOO_MANY_ACTIVE_API_KEYS');

      // The other mode has its own limit.
      const live = await http()
        .post(path)
        .set(admin())
        .send({ mode: 'live' })
        .expect(201);
      expect((await whoAmI(live.body.key).expect(200)).body.mode).toBe('live');
    });

    it('rotates with a grace period: old and new key both work', async () => {
      const { clientAppId, apiKey, apiKeyId } = await createTestClientApp(app);
      const rotatePath = `/v1/admin/client-apps/${clientAppId}/api-keys/${apiKeyId}/rotate`;

      const rotated = await http()
        .post(rotatePath)
        .set(admin())
        .send({})
        .expect(201);

      expect(rotated.body.previousApiKey.status).toBe('expiring');
      expect(rotated.body.previousApiKey.expiresAt).not.toBeNull();
      await whoAmI(apiKey).expect(200);
      await whoAmI(rotated.body.newApiKey.key).expect(200);

      const again = await http()
        .post(rotatePath)
        .set(admin())
        .send({})
        .expect(409);
      expect(again.body.error.code).toBe('API_KEY_ALREADY_ROTATING');
    });

    it('rotates with graceHours 0: the old key stops at once', async () => {
      const { clientAppId, apiKey, apiKeyId } = await createTestClientApp(app);

      const rotated = await http()
        .post(
          `/v1/admin/client-apps/${clientAppId}/api-keys/${apiKeyId}/rotate`,
        )
        .set(admin())
        .send({ graceHours: 0 })
        .expect(201);

      await whoAmI(apiKey).expect(401);
      await whoAmI(rotated.body.newApiKey.key).expect(200);
    });

    it('revokes a key immediately, and only once', async () => {
      const { clientAppId, apiKey, apiKeyId } = await createTestClientApp(app);
      const path = `/v1/admin/client-apps/${clientAppId}/api-keys/${apiKeyId}/revoke`;

      const revoked = await http().post(path).set(admin()).expect(200);
      expect(revoked.body.status).toBe('revoked');
      await whoAmI(apiKey).expect(401);

      const again = await http().post(path).set(admin()).expect(409);
      expect(again.body.error.code).toBe('API_KEY_ALREADY_REVOKED');
    });

    it("cannot touch another app's key", async () => {
      const first = await createTestClientApp(app);
      const second = await createTestClientApp(app);

      const response = await http()
        .post(
          `/v1/admin/client-apps/${first.clientAppId}/api-keys/${second.apiKeyId}/revoke`,
        )
        .set(admin())
        .expect(404);
      expect(response.body.error.code).toBe('API_KEY_NOT_FOUND');
      await whoAmI(second.apiKey).expect(200);
    });
  });

  describe('return origins', () => {
    it('adds a normalized origin, refuses duplicates and bad origins, removes it', async () => {
      const { clientAppId } = await createTestClientApp(app, {
        returnOrigins: [],
      });
      const path = `/v1/admin/client-apps/${clientAppId}/return-origins`;

      const added = await http()
        .post(path)
        .set(admin())
        .send({ origin: 'https://Pay.Example.com:443' })
        .expect(201);
      expect(added.body.origin).toBe('https://pay.example.com');

      const duplicate = await http()
        .post(path)
        .set(admin())
        .send({ origin: 'https://pay.example.com' })
        .expect(409);
      expect(duplicate.body.error.code).toBe('RETURN_ORIGIN_ALREADY_ADDED');

      const plainHttp = await http()
        .post(path)
        .set(admin())
        .send({ origin: 'http://pay.example.com' })
        .expect(422);
      expect(plainHttp.body.error.code).toBe('INVALID_RETURN_ORIGIN');

      await http().delete(`${path}/${added.body.id}`).set(admin()).expect(204);
      await http().delete(`${path}/${added.body.id}`).set(admin()).expect(404);
    });
  });

  describe('delete', () => {
    it('deletes an app without payments', async () => {
      const { clientAppId, apiKey } = await createTestClientApp(app);

      await http()
        .delete(`/v1/admin/client-apps/${clientAppId}`)
        .set(admin())
        .expect(204);

      await http()
        .get(`/v1/admin/client-apps/${clientAppId}`)
        .set(admin())
        .expect(404);
      await whoAmI(apiKey).expect(401);
    });
  });

  describe('audit log', () => {
    it('records who did what, and never the full key', async () => {
      const created = await http()
        .post('/v1/admin/client-apps')
        .set(admin())
        .set('x-admin-actor', 'rafa')
        .send({ name: 'Audited app' })
        .expect(201);
      const clientAppId = created.body.clientApp.id;
      const fullKey = created.body.apiKey.key;

      const log = await http()
        .get('/v1/admin/audit-logs')
        .query({ entityType: 'client_app', entityId: clientAppId })
        .set(admin())
        .expect(200);

      expect(log.body.items).toHaveLength(1);
      expect(log.body.items[0]).toMatchObject({
        actor: 'admin:rafa',
        action: 'client_app.created',
        entityId: clientAppId,
        correlationId: created.headers['x-correlation-id'],
      });
      expect(JSON.stringify(log.body)).not.toContain(fullKey);
    });
  });
});
