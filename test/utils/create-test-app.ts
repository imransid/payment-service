import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { AppConfig, type SwaggerConfig } from '../../src/config/app-config.js';
import { APP_OPTIONS, configureApp } from '../../src/configure-app.js';
import { setupSwagger } from '../../src/shared/interface/swagger/setup-swagger.js';

/**
 * Boots the real app in memory, set up exactly like main.ts, without opening a port.
 * Options: Swagger overrides, and provider overrides (for example a fake fetch for the
 * Kashier adapter), so tests can replace one dependency and keep everything else real.
 */
export async function createTestApp(
  overrides: {
    swagger?: Partial<SwaggerConfig>;
    configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
  } = {},
): Promise<NestExpressApplication> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (overrides.configure) builder = overrides.configure(builder);
  const moduleRef = await builder.compile();
  const app =
    moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS);
  const config = app.get(AppConfig);

  configureApp(app, config);
  setupSwagger(app, { ...config.swagger, ...overrides.swagger });
  await app.init();
  return app;
}
