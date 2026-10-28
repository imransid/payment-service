import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { ClientAppRepository } from '../client-app.repository.js';
import { WebhookEndpointReader } from '../webhook-endpoint-reader.js';

/** Stops webhooks for a client app. New events are then marked SKIPPED (they can be resent later). */
@Injectable()
export class RemoveWebhookEndpointUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly reader: WebhookEndpointReader,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(clientAppId: string, context: AuditContext): Promise<void> {
    return this.unitOfWork.run(async () => {
      const before = await this.reader.get(clientAppId);
      await this.repository.deleteWebhookEndpoint(clientAppId);
      await this.auditTrail.record({
        ...context,
        action: 'webhook_endpoint.removed',
        entityType: 'webhook_endpoint',
        entityId: clientAppId,
        before: { url: before.url, isEnabled: before.isEnabled },
      });
    });
  }
}
