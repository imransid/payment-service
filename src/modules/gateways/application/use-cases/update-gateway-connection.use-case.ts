import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { assertSettingsFitProvider, auditView } from '../connection-rules.js';
import { CredentialsCipher } from '../credentials-cipher.js';
import {
  type GatewayConnectionChanges,
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from '../gateway-connection.repository.js';
import { ProviderRegistry } from '../provider-registry.js';
import { loadConnection } from './query-gateway-connections.use-case.js';

export interface UpdateGatewayConnectionInput {
  label?: string | null;
  isEnabled?: boolean;
  priority?: number;
  isFallback?: boolean;
  supportedCurrencies?: string[];
  supportsConnectedAccounts?: boolean;
  /** Replaces all credentials at once. */
  credentials?: unknown;
}

/**
 * Changes routing settings (enabled, priority, fallback, currencies) or replaces the credentials.
 * This is how an app is switched to another gateway without a deploy. Provider and mode never change:
 * create a new connection for that.
 */
@Injectable()
export class UpdateGatewayConnectionUseCase {
  constructor(
    private readonly connections: GatewayConnectionRepository,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    clientAppId: string,
    id: string,
    input: UpdateGatewayConnectionInput,
    context: AuditContext,
  ): Promise<GatewayConnectionRecord> {
    return this.unitOfWork.run(async () => {
      const before = await loadConnection(this.connections, clientAppId, id);
      const provider = this.registry.get(before.provider);
      assertSettingsFitProvider(provider, {
        supportedCurrencies: input.supportedCurrencies,
        supportsConnectedAccounts: input.supportsConnectedAccounts,
      });

      const changes: GatewayConnectionChanges = {
        label: input.label,
        isEnabled: input.isEnabled,
        priority: input.priority,
        isFallback: input.isFallback,
        supportedCurrencies: input.supportedCurrencies,
        supportsConnectedAccounts: input.supportsConnectedAccounts,
      };
      if (input.credentials !== undefined) {
        const credentials = provider.validateCredentials(input.credentials);
        // Old payments are checked and refunded with this connection's credentials, so they
        // must stay on the same merchant account. A new key for the same account is fine.
        const oldAccount = provider.accountRef(
          this.cipher.decrypt(id, before.credentials),
        );
        if (
          provider.accountRef(credentials) !== oldAccount &&
          (await this.connections.hasAttempts(id))
        ) {
          throw new DomainError(
            'GATEWAY_ACCOUNT_CHANGE_NOT_ALLOWED',
            'These credentials belong to another merchant account, and this connection already has payments. Create a new connection instead.',
          );
        }
        changes.credentials = this.cipher.encrypt(id, credentials);
      }

      const after = await this.connections.update(id, changes);
      await this.auditTrail.record({
        ...context,
        action:
          input.credentials !== undefined
            ? 'gateway_connection.updated_with_new_credentials'
            : 'gateway_connection.updated',
        entityType: 'gateway_connection',
        entityId: id,
        before: auditView(before),
        after: auditView(after),
      });
      return after;
    });
  }
}
