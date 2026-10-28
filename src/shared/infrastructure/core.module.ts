import { Global, Module } from '@nestjs/common';
import { UnitOfWork } from '../application/unit-of-work.js';
import { CLOCK } from '../domain/clock.js';
import { SystemClock } from './clock/system-clock.js';
import { PrismaTransactions } from './prisma/prisma-transactions.js';
import { PrismaService } from './prisma/prisma.service.js';

/**
 * Infrastructure every module needs: the database client, transactions and the clock.
 * Global, so modules inject these without importing this module.
 */
@Global()
@Module({
  providers: [
    PrismaService,
    PrismaTransactions,
    { provide: UnitOfWork, useExisting: PrismaTransactions },
    { provide: CLOCK, useClass: SystemClock },
  ],
  exports: [PrismaService, PrismaTransactions, UnitOfWork, CLOCK],
})
export class CoreModule {}
