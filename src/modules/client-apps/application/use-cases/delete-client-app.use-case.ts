import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { loadClientApp } from '../client-app-lookup.js';
import { ClientAppRepository } from '../client-app.repository.js';

/**
 * Deletes a client app with its keys, origins and connections, but only if it never took a payment.
 * Payments are financial records and must survive, so an app with payments can only be disabled.
 */
@Injectable()
export class DeleteClientAppUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(id: string, context: AuditContext): Promise<void> {
    return this.unitOfWork.run(async () => {
      const before = await loadClientApp(this.repository, id);
      if (await this.repository.hasPayments(id)) {
        throw new DomainError(
          'CLIENT_APP_HAS_PAYMENTS',
          'This client app has payments, so it cannot be deleted. Disable it instead (PATCH isActive=false).',
        );
      }
      await this.repository.delete(id);
      await this.auditTrail.record({
        ...context,
        action: 'client_app.deleted',
        entityType: 'client_app',
        entityId: id,
        before,
      });
    });
  }
}
