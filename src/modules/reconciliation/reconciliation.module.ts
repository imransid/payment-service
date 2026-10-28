import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { ReconciliationJob } from './application/reconciliation.job.js';
import { ReconciliationRepository } from './application/reconciliation.repository.js';
import { PrismaReconciliationRepository } from './infrastructure/prisma-reconciliation.repository.js';
import { ReconciliationSchedule } from './infrastructure/reconciliation.schedule.js';

/** The job that re-checks pending payments with their gateway (missed webhooks, expiry). */
@Module({
  imports: [PaymentsModule],
  providers: [
    {
      provide: ReconciliationRepository,
      useClass: PrismaReconciliationRepository,
    },
    ReconciliationJob,
    ReconciliationSchedule,
  ],
  exports: [ReconciliationJob],
})
export class ReconciliationModule {}
