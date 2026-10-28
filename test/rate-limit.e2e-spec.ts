import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppConfig } from '../src/config/app-config.js';
import { RATE_LIMIT_SETTINGS } from '../src/shared/application/rate-limiter.js';
import { createTestClientApp, TEST_ADMIN_KEY } from './utils/admin.js';
import { createTestApp } from './utils/create-test-app.js';

/** One load balancer in front of the service: the client IP comes from X-Forwarded-For. */
class BehindOneProxyConfig extends AppConfig {
  override get trustProxyHops(): number {
    return 1;
  }
}

describe('rate limiting', () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp({
      configure: (builder) =>
        builder
          .overrideProvider(RATE_LIMIT_SETTINGS)
          .useValue({ enabled: true, perKeyPerMinute: 3, perIpPerMinute: 2 })
          .overrideProvider(AppConfig)
          .useClass(BehindOneProxyConfig),
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const whoAmI = (apiKey: string) =>
    http().get('/v1/client-app').set('x-api-key', apiKey);

  it('limits each API key per minute and answers 429 in the standard error shape', async () => {
    // Created with the admin key, which has its own bucket.
    const { apiKey } = await createTestClientApp(app);

    const allowed = [];
    for (let i = 0; i < 3; i++) allowed.push(await whoAmI(apiKey).expect(200));
    const refused = await whoAmI(apiKey).expect(429);

    expect(allowed.map((r) => r.headers['x-ratelimit-remaining'])).toEqual([
      '2',
      '1',
      '0',
    ]);
    expect(allowed[0]?.headers['x-ratelimit-limit']).toBe('3');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.body).toMatchObject({
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: expect.stringMatching(/^Too many requests/),
      },
      correlationId: refused.headers['x-correlation-id'],
    });
  });

  it("does not slow down another client app's key", async () => {
    const first = await createTestClientApp(app);
    const second = await createTestClientApp(app);
    for (let i = 0; i < 3; i++) await whoAmI(first.apiKey).expect(200);
    await whoAmI(first.apiKey).expect(429);

    await whoAmI(second.apiKey).expect(200);
  });

  it('limits requests without a key per client IP (X-Forwarded-For behind one proxy)', async () => {
    const health = (ip: string) =>
      http().get('/health').set('x-forwarded-for', ip);

    await health('198.51.100.1').expect(200);
    await health('198.51.100.1').expect(200);
    const refused = await health('198.51.100.1').expect(429);
    expect(refused.body.error.code).toBe('TOO_MANY_REQUESTS');

    await health('198.51.100.2').expect(200);
  });

  it('counts the admin key in its own bucket', async () => {
    const admin = () =>
      http().get('/v1/admin/client-apps').set('x-admin-key', TEST_ADMIN_KEY);
    // createTestClientApp calls above used it too; keep going until it is refused.
    let status = 200;
    for (let i = 0; i < 10 && status === 200; i++) {
      status = (await admin()).status;
    }
    expect(status).toBe(429);
  });
});
