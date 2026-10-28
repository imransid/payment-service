import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { AppConfig, type SwaggerConfig } from '../../src/config/app-config.js';
import { APP_OPTIONS, configureApp } from '../../src/configure-app.js';
import { setupSwagger } from '../../src/shared/interface/swagger/setup-swagger.js';

/**
 * Boots the real app in memory, set up exactly like main.ts, without opening a port.
 * Pass swagger overrides to test docs settings without touching env vars.
 */
export async function createTestApp(
  overrides: { swagger?: Partial<SwaggerConfig> } = {},
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app =
    moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS);
  const config = app.get(AppConfig);

  configureApp(app, config);
  setupSwagger(app, { ...config.swagger, ...overrides.swagger });
  await app.init();
  return app;
}
