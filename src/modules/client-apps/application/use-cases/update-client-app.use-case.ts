import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { loadClientApp } from '../client-app-lookup.js';
import {
  type ClientAppRecord,
  ClientAppRepository,
} from '../client-app.repository.js';

/** Renames or enables/disables a client app. A disabled app's API keys stop working at once. */
@Injectable()
export class UpdateClientAppUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    id: string,
    patch: { name?: string; isActive?: boolean },
    context: AuditContext,
  ): Promise<ClientAppRecord> {
    return this.unitOfWork.run(async () => {
      const before = await loadClientApp(this.repository, id);
      await this.repository.update(id, patch);
      const after = await loadClientApp(this.repository, id);
      await this.auditTrail.record({
        ...context,
        action: 'client_app.updated',
        entityType: 'client_app',
        entityId: id,
        before: { name: before.name, isActive: before.isActive },
        after: { name: after.name, isActive: after.isActive },
      });
      return after;
    });
  }
}
