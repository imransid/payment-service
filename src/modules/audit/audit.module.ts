import { Global, Module } from '@nestjs/common';
import { AuditTrail } from './application/audit-trail.js';
import { PrismaAuditTrail } from './infrastructure/prisma-audit-trail.js';
import { AdminAuditLogsController } from './interface/admin-audit-logs.controller.js';

/** Global: every module with admin actions writes to the same audit trail. */
@Global()
@Module({
  controllers: [AdminAuditLogsController],
  providers: [{ provide: AuditTrail, useClass: PrismaAuditTrail }],
  exports: [AuditTrail],
})
export class AuditModule {}
