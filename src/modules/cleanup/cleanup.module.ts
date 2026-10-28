import { Module } from '@nestjs/common';
import { CleanupJob } from './application/cleanup.job.js';
import { CleanupRepository } from './application/cleanup.repository.js';
import { CleanupSchedule } from './infrastructure/cleanup.schedule.js';
import { PrismaCleanupRepository } from './infrastructure/prisma-cleanup.repository.js';

/**
 * Deletes rows that are only kept for a while (idempotency records, raw gateway webhooks,
 * finished outbound webhooks). It reads several modules' tables directly on purpose: it is
 * housekeeping, not business logic, and it never touches payments or the audit log.
 */
@Module({
  providers: [
    { provide: CleanupRepository, useClass: PrismaCleanupRepository },
    CleanupJob,
    CleanupSchedule,
  ],
  exports: [CleanupJob],
})
export class CleanupModule {}
