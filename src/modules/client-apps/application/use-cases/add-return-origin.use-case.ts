import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { normalizeReturnOrigin } from '../../domain/return-origin.js';
import { loadClientApp } from '../client-app-lookup.js';
import {
  ClientAppRepository,
  type ReturnOriginRecord,
} from '../client-app.repository.js';

/** Allows payments of this app to send customers back to one more site (origin only, https). */
@Injectable()
export class AddReturnOriginUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    clientAppId: string,
    origin: string,
    context: AuditContext,
  ): Promise<ReturnOriginRecord> {
    const normalized = normalizeReturnOrigin(origin);
    return this.unitOfWork.run(async () => {
      await loadClientApp(this.repository, clientAppId);
      const record = await this.repository.addReturnOrigin(
        clientAppId,
        normalized,
      );
      await this.auditTrail.record({
        ...context,
        action: 'return_origin.added',
        entityType: 'return_origin',
        entityId: record.id,
        after: { clientAppId, origin: record.origin },
      });
      return record;
    });
  }
}
