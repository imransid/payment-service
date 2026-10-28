import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ConditionalModule } from '@nestjs/config';
import { AppConfigModule } from './config/app-config.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { CleanupModule } from './modules/cleanup/cleanup.module.js';
import { ClientAppsModule } from './modules/client-apps/client-apps.module.js';
import { GatewaysModule } from './modules/gateways/gateways.module.js';
import { FakeGatewayModule } from './modules/gateways/providers/fake/fake-gateway.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { WebhookReceiverModule } from './modules/notifications/testing/webhook-receiver.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { ProviderWebhooksModule } from './modules/provider-webhooks/provider-webhooks.module.js';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { AppLoggerModule } from './shared/infrastructure/logger/logger.module.js';
import { CoreModule } from './shared/infrastructure/core.module.js';
import { AllExceptionsFilter } from './shared/interface/filters/all-exceptions.filter.js';
import { RateLimitGuard } from './shared/interface/rate-limit/rate-limit.guard.js';
import { createValidationPipe } from './shared/interface/validation/create-validation-pipe.js';

function testingToolsEnabled(env: NodeJS.ProcessEnv): boolean {
  return env['FAKE_PROVIDER_ENABLED'] === 'true';
}

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    CoreModule,
    AuditModule,
    HealthModule,
    ClientAppsModule,
    GatewaysModule,
    PaymentsModule,
    ProviderWebhooksModule,
    NotificationsModule,
    ReconciliationModule,
    CleanupModule,
    // Local testing aids (fake gateway, test webhook receiver) exist only where
    // FAKE_PROVIDER_ENABLED=true (env validation resolves the default and refuses true in production).
    ConditionalModule.registerWhen(FakeGatewayModule, testingToolsEnabled),
    ConditionalModule.registerWhen(WebhookReceiverModule, testingToolsEnabled),
  ],
  providers: [
    // Registered here instead of in main.ts, so e2e tests get the same validation and error handling.
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Global, so it runs before the API key and admin key guards and counts every request.
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
})
export class AppModule {}
