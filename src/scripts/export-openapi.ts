import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Writes the OpenAPI spec to docs/openapi.json, so API changes show up in pull requests.
// Run it with `npm run docs:export`. That builds first, so the Swagger CLI plugin output is included.

// The app validates env as soon as it is imported. These defaults let the export
// run without a .env file, for example in CI. They are set before the imports below.
process.env.APP_ENV ??= 'local';
process.env.LOG_LEVEL ??= 'silent';
// The committed spec documents production: no local-only testing endpoints.
process.env.FAKE_PROVIDER_ENABLED = 'false';
process.env.JOBS_ENABLED = 'false';

const { AppModule } = await import('../app.module.js');
const { AppConfig } = await import('../config/app-config.js');
const { APP_OPTIONS, configureApp } = await import('../configure-app.js');
const { createOpenApiDocument } =
  await import('../shared/interface/swagger/setup-swagger.js');

// The app is created but never started, so nothing listens on a port.
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  ...APP_OPTIONS,
  logger: false,
});
const config = app.get(AppConfig);
configureApp(app, config);
const document = createOpenApiDocument(app, config.swagger.servers);
await app.close();

const outFile = resolve('docs/openapi.json');
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(document, null, 2)}\n`);
console.log(`OpenAPI spec written to ${outFile}`);
