import { Global, Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AppConfig } from '../../config/app-config.js';
import { IdempotencyStore } from '../application/idempotency-store.js';
import { RateLimitStore } from '../application/rate-limit-store.js';
import {
  RATE_LIMIT_SETTINGS,
  RateLimiter,
} from '../application/rate-limiter.js';
import { SecretCipher } from '../application/secret-cipher.js';
import { UnitOfWork } from '../application/unit-of-work.js';
import { CLOCK } from '../domain/clock.js';
import { SystemClock } from './clock/system-clock.js';
import { EncryptionService } from './crypto/encryption.service.js';
import { EnvKeyProvider, KeyProvider } from './crypto/key-provider.js';
import { HttpClient } from './http/http-client.js';
import { PrismaIdempotencyStore } from './idempotency/prisma-idempotency.store.js';
import { JobScheduler } from './jobs/job-scheduler.js';
import { PrismaTransactions } from './prisma/prisma-transactions.js';
import { InMemoryRateLimitStore } from './rate-limit/in-memory-rate-limit.store.js';
import { PrismaService } from './prisma/prisma.service.js';

/**
 * Infrastructure every module needs: database client, transactions, clock, idempotency store,
 * encryption, the HTTP client, the background job scheduler and the rate limiter.
 * Global, so modules inject these without importing this module.
 */
@Global()
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [
    PrismaService,
    PrismaTransactions,
    { provide: UnitOfWork, useExisting: PrismaTransactions },
    { provide: CLOCK, useClass: SystemClock },
    { provide: IdempotencyStore, useClass: PrismaIdempotencyStore },
    {
      provide: KeyProvider,
      useFactory: (config: AppConfig) =>
        new EnvKeyProvider(config.encryption.key, config.encryption.keyId),
      inject: [AppConfig],
    },
    EncryptionService,
    { provide: SecretCipher, useExisting: EncryptionService },
    // One HTTP client for every outgoing call (gateways, client webhooks). Tests replace it.
    { provide: HttpClient, useFactory: () => new HttpClient() },
    JobScheduler,
    {
      provide: RATE_LIMIT_SETTINGS,
      useFactory: (config: AppConfig) => config.rateLimit,
      inject: [AppConfig],
    },
    { provide: RateLimitStore, useValue: new InMemoryRateLimitStore() },
    RateLimiter,
  ],
  exports: [
    PrismaService,
    PrismaTransactions,
    UnitOfWork,
    CLOCK,
    IdempotencyStore,
    EncryptionService,
    SecretCipher,
    HttpClient,
    JobScheduler,
    RateLimiter,
  ],
})
export class CoreModule {}
