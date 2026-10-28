import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

/** Must match ADMIN_KEY in vitest.config.e2e.ts. */
export const TEST_ADMIN_KEY = 'e2e-admin-key-0123456789abcdefghijklmnopqrstuv';

export interface TestClientApp {
  clientAppId: string;
  apiKey: string;
  apiKeyId: string;
}

let counter = 0;

/** Creates a client app through the admin API, with a unique name and optional return origins. */
export async function createTestClientApp(
  app: NestExpressApplication,
  options: {
    name?: string;
    mode?: 'test' | 'live';
    returnOrigins?: string[];
  } = {},
): Promise<TestClientApp> {
  counter += 1;
  const response = await request(app.getHttpServer())
    .post('/v1/admin/client-apps')
    .set('x-admin-key', TEST_ADMIN_KEY)
    .send({
      name: options.name ?? `e2e app ${Date.now()}-${counter}`,
      initialApiKeyMode: options.mode ?? 'test',
      returnOrigins: options.returnOrigins ?? ['https://shop.example.com'],
    })
    .expect(201);
  const body = response.body as {
    clientApp: { id: string };
    apiKey: { key: string; id: string };
  };
  return {
    clientAppId: body.clientApp.id,
    apiKey: body.apiKey.key,
    apiKeyId: body.apiKey.id,
  };
}

/** Adds a gateway connection through the admin API and returns its id. */
export async function createTestConnection(
  app: NestExpressApplication,
  clientAppId: string,
  body: Record<string, unknown> = {
    provider: 'fake',
    mode: 'test',
    credentials: {},
  },
): Promise<string> {
  const response = await request(app.getHttpServer())
    .post(`/v1/admin/client-apps/${clientAppId}/gateway-connections`)
    .set('x-admin-key', TEST_ADMIN_KEY)
    .send(body)
    .expect(201);
  return (response.body as { id: string }).id;
}
