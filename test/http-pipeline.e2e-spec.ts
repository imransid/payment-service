import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/create-test-app.js';

// Behavior every endpoint gets for free from configureApp, the error filter and the middleware.
describe('HTTP pipeline', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('correlation id', () => {
    it('generates one for every response', async () => {
      const response = await request(app.getHttpServer()).get('/health');

      expect(response.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("reuses the caller's id when it is safe", async () => {
      const response = await request(app.getHttpServer())
        .get('/health')
        .set('x-correlation-id', 'order-123.retry_2');

      expect(response.headers['x-correlation-id']).toBe('order-123.retry_2');
    });

    it("replaces the caller's id when it could fake log lines", async () => {
      const response = await request(app.getHttpServer())
        .get('/health')
        .set('x-correlation-id', 'abc def {"level":50}');

      expect(response.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  describe('error shape', () => {
    it('answers an unknown route with 404 and the standard error body', async () => {
      const response = await request(app.getHttpServer())
        .get('/nope')
        .expect(404);

      expect(response.body).toEqual({
        error: { code: 'NOT_FOUND', message: 'Cannot GET /nope' },
        correlationId: response.headers['x-correlation-id'],
      });
    });

    it('answers invalid JSON with 400 INVALID_JSON and does not echo the body', async () => {
      const response = await request(app.getHttpServer())
        .post('/nope')
        .set('content-type', 'application/json')
        .send('{"card": "5123450000000008", oops');

      expect(response.status).toBe(400);
      expect(response.body.error).toEqual({
        code: 'INVALID_JSON',
        message: 'Request body is not valid JSON',
      });
      expect(JSON.stringify(response.body)).not.toContain('5123450000000008');
    });

    it('answers a body over BODY_LIMIT with 413 PAYLOAD_TOO_LARGE', async () => {
      const response = await request(app.getHttpServer())
        .post('/nope')
        .set('content-type', 'application/json')
        .send(JSON.stringify({ filler: 'a'.repeat(150_000) }));

      expect(response.status).toBe(413);
      expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    });
  });

  describe('security headers', () => {
    it('sets helmet headers and hides the framework', async () => {
      const response = await request(app.getHttpServer()).get('/health');

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-security-policy']).toBeDefined();
      expect(response.headers['x-powered-by']).toBeUndefined();
    });

    it('never sends CORS headers, so browsers cannot call the API from other sites', async () => {
      const response = await request(app.getHttpServer())
        .options('/health')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'POST');

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
});
