import { Inject, Injectable } from '@nestjs/common';
import { AppConfig } from '../../../../config/app-config.js';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { SecretCipher } from '../../../../shared/application/secret-cipher.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { randomToken } from '../../../../shared/infrastructure/crypto/hashing.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { validateWebhookUrl } from '../../domain/webhook-url.js';
import { loadClientApp } from '../client-app-lookup.js';
import {
  ClientAppRepository,
  type WebhookEndpointRecord,
} from '../client-app.repository.js';
import { webhookSecretAad } from '../webhook-endpoint-reader.js';

export function newSigningSecret(): string {
  return `whsec_${randomToken(32)}`;
}

/**
 * Sets (or changes) where a client app receives webhooks. The first time, a signing secret is
 * created and returned once. Later calls keep the secret: use rotate-secret to change it.
 */
@Injectable()
export class SetWebhookEndpointUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly cipher: SecretCipher,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    clientAppId: string,
    input: { url: string; isEnabled: boolean },
    context: AuditContext,
  ): Promise<{
    endpoint: WebhookEndpointRecord;
    signingSecret: string | null;
  }> {
    const url = validateWebhookUrl(input.url, this.config.isLocal);
    return this.unitOfWork.run(async () => {
      await loadClientApp(this.repository, clientAppId);
      const before = await this.repository.findWebhookEndpoint(clientAppId);
      const signingSecret = before ? null : newSigningSecret();
      const endpoint = await this.repository.saveWebhookEndpoint({
        clientAppId,
        url,
        isEnabled: input.isEnabled,
        secret: before
          ? before.secret
          : this.cipher.encrypt(
              signingSecret as string,
              webhookSecretAad(clientAppId),
            ),
        secretRotatedAt: before ? before.secretRotatedAt : this.clock.now(),
      });
      await this.auditTrail.record({
        ...context,
        action: before
          ? 'webhook_endpoint.updated'
          : 'webhook_endpoint.created',
        entityType: 'webhook_endpoint',
        entityId: clientAppId,
        before: before
          ? { url: before.url, isEnabled: before.isEnabled }
          : undefined,
        after: { url: endpoint.url, isEnabled: endpoint.isEnabled },
      });
      return { endpoint, signingSecret };
    });
  }
}
