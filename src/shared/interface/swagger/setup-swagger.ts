import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import type { SwaggerConfig } from '../../../config/app-config.js';
import { APP_VERSION } from '../../../config/app-info.js';
import type { SwaggerServer } from '../../../config/env.validation.js';
import { API_TAG_DESCRIPTIONS, SecurityScheme } from './api-tags.js';
import { basicAuth } from './basic-auth.middleware.js';

// All Swagger setup lives in this file. main.ts calls setupSwagger, nothing else touches it.

export const DOCS_PATH = 'docs';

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

const DESCRIPTION = [
  'Take payments from any client app without knowing which payment gateway is used underneath.',
  '',
  '**How a payment flows**',
  '',
  '1. **Create:** your backend calls `POST /v1/payments` with an `Idempotency-Key` header and gets a `paymentId` and a `checkoutUrl`.',
  "2. **Checkout:** send the customer to `checkoutUrl`. They pay on the gateway's hosted page, so card data never touches your app or this service.",
  '3. **Confirm:** the gateway notifies this service. We check the signature and re-check the status with the gateway before marking the payment as succeeded.',
  '4. **Return:** the customer is sent back to your `returnUrl` with `paymentId` and `status`. Treat this as a hint only.',
  '5. **Trust:** confirm the final status from our signed webhook to your app, or with `GET /v1/payments/{id}`.',
  '',
  '**Auth:** client app endpoints use the `x-api-key` header, admin endpoints use `x-admin-key`. Click **Authorize** to set them.',
  '',
  '**Errors** always look like `{ "error": { "code", "message", "details" }, "correlationId" }`. Quote the `correlationId` when reporting a problem.',
].join('\n');

/** Builds the OpenAPI document. Used by setupSwagger and by `npm run docs:export`. */
export function createOpenApiDocument(
  app: INestApplication,
  servers: SwaggerServer[],
): OpenAPIObject {
  const builder = new DocumentBuilder()
    .setTitle('Payment Service API')
    .setDescription(DESCRIPTION)
    .setVersion(APP_VERSION)
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'x-api-key',
        description:
          'Client app API key. Issued by an admin and shown only once.',
      },
      SecurityScheme.ApiKey,
    )
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'x-admin-key',
        description:
          'Admin key from the service config. Only for admin endpoints.',
      },
      SecurityScheme.AdminKey,
    );
  for (const server of servers)
    builder.addServer(server.url, server.description);

  // autoTagControllers off: an untagged endpoint must stay untagged, so the docs test catches it.
  const document = SwaggerModule.createDocument(app, builder.build(), {
    autoTagControllers: false,
  });
  document.tags = usedTagsInOrder(document);
  return document;
}

/** Serves the UI at /docs and the spec at /docs-json and /docs-yaml, behind basic auth when configured. */
export function setupSwagger(
  app: NestExpressApplication,
  config: SwaggerConfig,
): void {
  if (!config.enabled) return;

  if (config.credentials) {
    app.use(
      [`/${DOCS_PATH}`, `/${DOCS_PATH}-json`, `/${DOCS_PATH}-yaml`],
      basicAuth(config.credentials),
    );
  }

  SwaggerModule.setup(
    DOCS_PATH,
    app,
    () => createOpenApiDocument(app, config.servers),
    {
      jsonDocumentUrl: `${DOCS_PATH}-json`,
      yamlDocumentUrl: `${DOCS_PATH}-yaml`,
      customSiteTitle: 'Payment Service API',
      swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
        docExpansion: 'none',
      },
    },
  );
}

// Only tags that have at least one endpoint, in the order of API_TAG_DESCRIPTIONS.
// Otherwise Swagger UI shows empty sections for modules that are not built yet.
function usedTagsInOrder(document: OpenAPIObject): OpenAPIObject['tags'] {
  const used = new Set(
    Object.values(document.paths).flatMap((pathItem) =>
      HTTP_METHODS.flatMap((method) => pathItem[method]?.tags ?? []),
    ),
  );
  return Object.entries(API_TAG_DESCRIPTIONS)
    .filter(([name]) => used.has(name))
    .map(([name, description]) => ({ name, description }));
}
