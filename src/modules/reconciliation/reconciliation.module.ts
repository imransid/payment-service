import { Module } from '@nestjs/common';
import { GatewaysModule } from '../gateways/gateways.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { ReconciliationJob } from './application/reconciliation.job.js';
import { ReconciliationRepository } from './application/reconciliation.repository.js';
import { PrismaReconciliationRepository } from './infrastructure/prisma-reconciliation.repository.js';
import { ReconciliationSchedule } from './infrastructure/reconciliation.schedule.js';

/** The job that re-checks pending payments with their gateway (missed webhooks, expiry). */
@Module({
  imports: [GatewaysModule, PaymentsModule],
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
