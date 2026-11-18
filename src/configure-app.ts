import type { IncomingMessage } from 'node:http';
import { type NestApplicationOptions, VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import type { AppConfig } from './config/app-config.js';
import { correlationIdMiddleware } from './shared/interface/correlation/correlation-id.middleware.js';
import { bodyParserErrorsMiddleware } from './shared/interface/errors/body-parser-errors.middleware.js';

/** Options for creating the app. Shared by main.ts and the e2e tests. */
export const APP_OPTIONS: NestApplicationOptions = {
  // Hold Nest's startup logs until pino is ready, so every line has the same format.
  bufferLogs: true,
  // Keep the exact request bytes on req.rawBody. Webhook signatures (Phase 8) are checked against them.
  rawBody: true,
  // configureApp registers the body parsers itself, with our size limit: JSON everywhere, and
  // form bodies for gateway webhooks only.
  bodyParser: false,
};

/**
 * HTTP setup shared by main.ts and the e2e tests, so tests run against the same app as production.
 * Order matters: Express runs middleware in the order it is added.
 */
export function configureApp(
  app: NestExpressApplication,
  config: AppConfig,
): void {
  app.useLogger(app.get(Logger));
  // Behind a load balancer, take the client IP from X-Forwarded-For (only that many hops are trusted).
  if (config.trustProxyHops > 0) app.set('trust proxy', config.trustProxyHops);
  app.use(correlationIdMiddleware); // first, so every response, even an early error, carries the id
  app.use(helmet());
  app.useBodyParser('json', { limit: config.bodyLimit });
  // Form bodies only for gateway webhooks (Telr's Transaction Advice). The API itself is JSON only.
  app.useBodyParser('urlencoded', {
    limit: config.bodyLimit,
    extended: false,
    type: (req: IncomingMessage) =>
      (req.url ?? '').startsWith('/v1/webhooks/') &&
      (req.headers['content-type'] ?? '').startsWith(
        'application/x-www-form-urlencoded',
      ),
  });
  app.use(bodyParserErrorsMiddleware); // must come right after the body parsers
  app.enableVersioning({ type: VersioningType.URI }); // controllers with version '1' get /v1/...
  // On SIGTERM (docker stop, deploys): stop jobs, let them finish, then close the database.
  app.enableShutdownHooks();
  // CORS is never enabled: this API is called server to server, not from browsers.
}
