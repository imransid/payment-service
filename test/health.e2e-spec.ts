import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { APP_VERSION } from '../src/config/app-info.js';
import { createTestApp } from './utils/create-test-app.js';

describe('health endpoints', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns ok with the version and uptime, without an API key', async () => {
    const response = await request(app.getHttpServer())
      .get('/health')
      .expect(200);

    expect(response.body).toEqual({
      status: 'ok',
      version: APP_VERSION,
      uptimeSeconds: expect.any(Number),
    });
  });

  it('GET /health/ready checks the database and returns ok', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);

    expect(response.body).toEqual({ status: 'ok', database: 'up' });
  });

  it('stays outside API versioning (no /v1 prefix)', async () => {
    await request(app.getHttpServer()).get('/v1/health').expect(404);
  });
});
