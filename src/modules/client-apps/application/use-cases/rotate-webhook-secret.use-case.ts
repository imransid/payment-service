import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { SecretCipher } from '../../../../shared/application/secret-cipher.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import {
  ClientAppRepository,
  type WebhookEndpointRecord,
} from '../client-app.repository.js';
import {
  WebhookEndpointReader,
  webhookSecretAad,
} from '../webhook-endpoint-reader.js';
import { newSigningSecret } from './set-webhook-endpoint.use-case.js';

/** Replaces the signing secret. The new one is returned once; the old one stops at once. */
@Injectable()
export class RotateWebhookSecretUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly reader: WebhookEndpointReader,
    private readonly cipher: SecretCipher,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    clientAppId: string,
    context: AuditContext,
  ): Promise<{ endpoint: WebhookEndpointRecord; signingSecret: string }> {
    return this.unitOfWork.run(async () => {
      const current = await this.reader.get(clientAppId);
      const signingSecret = newSigningSecret();
      const endpoint = await this.repository.saveWebhookEndpoint({
        ...current,
        secret: this.cipher.encrypt(
          signingSecret,
          webhookSecretAad(clientAppId),
        ),
        secretRotatedAt: this.clock.now(),
      });
      await this.auditTrail.record({
        ...context,
        action: 'webhook_endpoint.secret_rotated',
        entityType: 'webhook_endpoint',
        entityId: clientAppId,
        after: { secretRotatedAt: endpoint.secretRotatedAt },
      });
      return { endpoint, signingSecret };
    });
  }
}
