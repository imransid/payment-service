import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminAuth } from '../../../shared/interface/auth/admin-auth.decorator.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { AuditTrail } from '../application/audit-trail.js';
import { AuditLogListDto, ListAuditLogsQueryDto } from './audit-log.dto.js';

@ApiTags(ApiTag.AdminAuditLog)
@AdminAuth()
@Controller({ path: 'admin/audit-logs', version: '1' })
export class AdminAuditLogsController {
  constructor(private readonly auditTrail: AuditTrail) {}

  @Get()
  @ApiOperation({
    operationId: 'listAuditLogs',
    summary: 'List audit log entries',
    description:
      'Every admin action, newest first: who, what, when, and the state before and after (secrets masked). Filter by entityType and entityId.',
  })
  @ApiOkResponse({
    type: AuditLogListDto,
    description: 'A page of audit entries.',
  })
  @ApiStandardErrors(400, 401)
  async list(@Query() query: ListAuditLogsQueryDto): Promise<AuditLogListDto> {
    const { items, total } = await this.auditTrail.list(query);
    return { items, total, limit: query.limit, offset: query.offset };
  }
}
