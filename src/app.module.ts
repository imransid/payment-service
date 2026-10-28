import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { AppConfigModule } from './config/app-config.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { AppLoggerModule } from './shared/infrastructure/logger/logger.module.js';
import { PrismaModule } from './shared/infrastructure/prisma/prisma.module.js';
import { AllExceptionsFilter } from './shared/interface/filters/all-exceptions.filter.js';
import { createValidationPipe } from './shared/interface/validation/create-validation-pipe.js';

@Module({
  imports: [AppConfigModule, AppLoggerModule, PrismaModule, HealthModule],
  providers: [
    // Registered here instead of in main.ts, so e2e tests get the same validation and error handling.
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
