import { Global, Module } from '@nestjs/common';
import { IdempotencyStore } from '../application/idempotency-store.js';
import { UnitOfWork } from '../application/unit-of-work.js';
import { CLOCK } from '../domain/clock.js';
import { SystemClock } from './clock/system-clock.js';
import { PrismaIdempotencyStore } from './idempotency/prisma-idempotency.store.js';
import { PrismaTransactions } from './prisma/prisma-transactions.js';
import { PrismaService } from './prisma/prisma.service.js';

/**
 * Infrastructure every module needs: the database client, transactions, the clock and the idempotency store.
 * Global, so modules inject these without importing this module.
 */
@Global()
@Module({
  providers: [
    PrismaService,
    PrismaTransactions,
    { provide: UnitOfWork, useExisting: PrismaTransactions },
    { provide: CLOCK, useClass: SystemClock },
    { provide: IdempotencyStore, useClass: PrismaIdempotencyStore },
  ],
  exports: [
    PrismaService,
    PrismaTransactions,
    UnitOfWork,
    CLOCK,
    IdempotencyStore,
  ],
})
export class CoreModule {}
