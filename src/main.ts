import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { AppConfig } from './config/app-config.js';
import { APP_OPTIONS, configureApp } from './configure-app.js';
import { setupSwagger } from './shared/interface/swagger/setup-swagger.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    APP_OPTIONS,
  );
  const config = app.get(AppConfig);

  configureApp(app, config);
  setupSwagger(app, config.swagger);
  // On SIGTERM (docker stop, deploys): stop jobs, let them finish, then close the database.
  app.enableShutdownHooks();

  await app.listen(config.port);
  app
    .get(Logger)
    .log(
      `Listening on port ${config.port} (APP_ENV=${config.env}, docs ${config.swagger.enabled ? 'on' : 'off'})`,
      'Bootstrap',
    );
}

await bootstrap();
