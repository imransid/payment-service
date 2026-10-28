import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { loadClientApp } from '../client-app-lookup.js';
import { ClientAppRepository } from '../client-app.repository.js';

@Injectable()
export class RemoveReturnOriginUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    clientAppId: string,
    originId: string,
    context: AuditContext,
  ): Promise<void> {
    return this.unitOfWork.run(async () => {
      await loadClientApp(this.repository, clientAppId);
      const removed = await this.repository.removeReturnOrigin(
        clientAppId,
        originId,
      );
      if (!removed) {
        throw new DomainError(
          'RETURN_ORIGIN_NOT_FOUND',
          'Return origin not found for this client app',
        );
      }
      await this.auditTrail.record({
        ...context,
        action: 'return_origin.removed',
        entityType: 'return_origin',
        entityId: originId,
        before: { clientAppId, origin: removed.origin },
      });
    });
  }
}
