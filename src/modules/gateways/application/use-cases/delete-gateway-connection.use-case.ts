import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { auditView } from '../connection-rules.js';
import { GatewayConnectionRepository } from '../gateway-connection.repository.js';
import { loadConnection } from './query-gateway-connections.use-case.js';

/** Deletes a connection that was never used. Used ones stay (payments point to them): disable instead. */
@Injectable()
export class DeleteGatewayConnectionUseCase {
  constructor(
    private readonly connections: GatewayConnectionRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    clientAppId: string,
    id: string,
    context: AuditContext,
  ): Promise<void> {
    return this.unitOfWork.run(async () => {
      const before = await loadConnection(this.connections, clientAppId, id);
      if (await this.connections.hasAttempts(id)) {
        throw new DomainError(
          'GATEWAY_CONNECTION_IN_USE',
          'Payments were made through this connection, so it cannot be deleted. Disable it instead (isEnabled=false).',
        );
      }
      await this.connections.delete(id);
      await this.auditTrail.record({
        ...context,
        action: 'gateway_connection.deleted',
        entityType: 'gateway_connection',
        entityId: id,
        before: auditView(before),
      });
    });
  }
}
