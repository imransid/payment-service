import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { APP_VERSION } from '../src/config/app-info.js';
import { createTestApp } from './utils/create-test-app.js';

describe('GET /health', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns ok with the version and uptime, without an API key', async () => {
    const response = await request(app.getHttpServer())
      .get('/health')
      .expect(200);

    expect(response.body).toEqual({
      status: 'ok',
      version: APP_VERSION,
      uptimeSeconds: expect.any(Number),
    });
  });

  it('stays outside API versioning (no /v1 prefix)', async () => {
    await request(app.getHttpServer()).get('/v1/health').expect(404);
  });
});
