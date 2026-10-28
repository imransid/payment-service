import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { AppConfigModule } from './config/app-config.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { ClientAppsModule } from './modules/client-apps/client-apps.module.js';
import { GatewaysModule } from './modules/gateways/gateways.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { AppLoggerModule } from './shared/infrastructure/logger/logger.module.js';
import { CoreModule } from './shared/infrastructure/core.module.js';
import { AllExceptionsFilter } from './shared/interface/filters/all-exceptions.filter.js';
import { createValidationPipe } from './shared/interface/validation/create-validation-pipe.js';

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
  ],
  providers: [
    // Registered here instead of in main.ts, so e2e tests get the same validation and error handling.
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
