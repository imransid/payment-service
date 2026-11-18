import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { API_TAG_DESCRIPTIONS } from '../src/shared/interface/swagger/api-tags.js';
import { createTestApp } from './utils/create-test-app.js';

// Endpoints called by gateways or browsers, which cannot send our API keys.
// Every other endpoint must declare a security scheme. Add to this list only on purpose.
const PUBLIC_OPERATION_IDS = new Set([
  'getHealth',
  'getReadiness',
  'handleCheckoutReturn',
  'showFakeCheckout',
  'payFakeCheckout',
  'completeFakeCheckout',
  'receiveProviderWebhook',
  'receiveProviderAccountWebhook',
  'receiveTestWebhook',
]);

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

type Operation = NonNullable<OpenAPIObject['paths'][string]['get']>;

function listOperations(document: OpenAPIObject) {
  return Object.entries(document.paths).flatMap(([path, pathItem]) =>
    HTTP_METHODS.flatMap((method) => {
      const operation = pathItem[method];
      return operation
        ? [{ route: `${method.toUpperCase()} ${path}`, operation }]
        : [];
    }),
  );
}

function responseSchemaRef(
  operation: Operation,
  status: string,
): string | undefined {
  const response = operation.responses[status] as
    { content?: Record<string, { schema?: { $ref?: string } }> } | undefined;
  return response?.content?.['application/json']?.schema?.$ref;
}

// This test is the guard that stops undocumented endpoints from slipping in.
describe('OpenAPI document (/docs-json)', () => {
  let app: NestExpressApplication;
  let document: OpenAPIObject;

  beforeAll(async () => {
    app = await createTestApp();
    const response = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    document = response.body as OpenAPIObject;
  });

  afterAll(async () => {
    await app.close();
  });

  it('documents at least one endpoint', () => {
    expect(listOperations(document).length).toBeGreaterThan(0);
  });

  it('gives every endpoint a stable camelCase operationId (no generated Controller_method ids)', () => {
    for (const { route, operation } of listOperations(document)) {
      expect(operation.operationId, route).toMatch(/^[a-z][a-zA-Z0-9]*$/);
    }
  });

  it('uses each operationId only once', () => {
    const ids = listOperations(document).map(
      ({ operation }) => operation.operationId,
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('tags every endpoint with a tag from API_TAG_DESCRIPTIONS', () => {
    const knownTags = Object.keys(API_TAG_DESCRIPTIONS);
    for (const { route, operation } of listOperations(document)) {
      expect(operation.tags, route).toHaveLength(1);
      expect(knownTags, route).toContain(operation.tags?.[0]);
    }
  });

  it('gives every endpoint a summary and a description', () => {
    for (const { route, operation } of listOperations(document)) {
      expect(operation.summary, route).toBeTruthy();
      expect(operation.description, route).toBeTruthy();
    }
  });

  it('documents a success response with a description on every endpoint', () => {
    for (const { route, operation } of listOperations(document)) {
      const success = Object.entries(operation.responses).filter(([status]) =>
        /^[23]\d\d$/.test(status),
      );
      expect(success.length, route).toBeGreaterThan(0);
      for (const [status, response] of success) {
        expect(
          (response as { description?: string }).description,
          `${route} ${status}`,
        ).toBeTruthy();
      }
    }
  });

  it('documents errors with ErrorResponseDto on every endpoint (via @ApiStandardErrors)', () => {
    for (const { route, operation } of listOperations(document)) {
      const errorStatuses = Object.keys(operation.responses).filter((status) =>
        /^[45]\d\d$/.test(status),
      );
      expect(errorStatuses, route).toContain('500');
      for (const status of errorStatuses) {
        expect(responseSchemaRef(operation, status), `${route} ${status}`).toBe(
          '#/components/schemas/ErrorResponseDto',
        );
      }
    }
  });

  it('documents 429 on every endpoint (every request is rate limited)', () => {
    for (const { route, operation } of listOperations(document)) {
      expect(responseSchemaRef(operation, '429'), route).toBe(
        '#/components/schemas/ErrorResponseDto',
      );
    }
  });

  it('marks every non-public endpoint with a security scheme', () => {
    for (const { route, operation } of listOperations(document)) {
      if (PUBLIC_OPERATION_IDS.has(operation.operationId ?? '')) continue;
      expect(operation.security?.length, route).toBeGreaterThan(0);
    }
  });

  it('uses admin-key on Admin endpoints and api-key on every other locked endpoint', () => {
    for (const { route, operation } of listOperations(document)) {
      if (PUBLIC_OPERATION_IDS.has(operation.operationId ?? '')) continue;
      const schemes = (operation.security ?? []).flatMap((entry) =>
        Object.keys(entry),
      );
      const expected = operation.tags?.[0]?.startsWith('Admin:')
        ? 'admin-key'
        : 'api-key';
      expect(schemes, route).toEqual([expected]);
    }
  });

  it('declares no security on public endpoints', () => {
    for (const { route, operation } of listOperations(document)) {
      if (!PUBLIC_OPERATION_IDS.has(operation.operationId ?? '')) continue;
      expect(operation.security ?? [], route).toEqual([]);
    }
  });

  it('declares the api-key and admin-key security schemes', () => {
    expect(document.components?.securitySchemes).toMatchObject({
      'api-key': { type: 'apiKey', in: 'header', name: 'x-api-key' },
      'admin-key': { type: 'apiKey', in: 'header', name: 'x-admin-key' },
    });
  });

  it('includes what the Swagger CLI plugin adds (types and descriptions from comments)', () => {
    const health = document.components?.schemas?.HealthResponseDto as {
      properties: Record<string, { type?: string; description?: string }>;
      required: string[];
    };
    expect(health.properties.version).toMatchObject({
      type: 'string',
      description: 'Service version, from package.json.',
    });
    expect(health.required).toEqual(
      expect.arrayContaining(['status', 'version', 'uptimeSeconds']),
    );
  });

  it('also serves the spec as YAML', async () => {
    const response = await request(app.getHttpServer())
      .get('/docs-yaml')
      .expect(200);
    expect(response.text).toMatch(/^openapi: 3/);
  });
});

describe('docs access', () => {
  it('asks for basic auth when credentials are configured', async () => {
    const app = await createTestApp({
      swagger: {
        credentials: { user: 'docs', password: 'correct-horse-battery' },
      },
    });
    const server = app.getHttpServer();

    try {
      const missing = await request(server).get('/docs-json').expect(401);
      expect(missing.headers['www-authenticate']).toMatch(/^Basic/);
      expect(missing.body.error.code).toBe('UNAUTHORIZED');

      await request(server)
        .get('/docs-json')
        .auth('docs', 'wrong-password')
        .expect(401);
      await request(server)
        .get('/docs')
        .auth('docs', 'wrong-password')
        .expect(401);
      await request(server)
        .get('/docs-json')
        .auth('docs', 'correct-horse-battery')
        .expect(200);
    } finally {
      await app.close();
    }
  });

  it('serves nothing when Swagger is disabled', async () => {
    const app = await createTestApp({ swagger: { enabled: false } });

    try {
      await request(app.getHttpServer()).get('/docs-json').expect(404);
      await request(app.getHttpServer()).get('/docs').expect(404);
    } finally {
      await app.close();
    }
  });
});
