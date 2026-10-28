import { Global, Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AppConfig } from '../../config/app-config.js';
import { IdempotencyStore } from '../application/idempotency-store.js';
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
import { PrismaService } from './prisma/prisma.service.js';

/**
 * Infrastructure every module needs: database client, transactions, clock, idempotency store,
 * encryption, the HTTP client and the background job scheduler.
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
  ],
})
export class CoreModule {}
