import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { ClientAppRepository } from '../../../client-apps/application/client-app.repository.js';
import { loadClientApp } from '../../../client-apps/application/client-app-lookup.js';
import { assertSettingsFitProvider, auditView } from '../connection-rules.js';
import { CredentialsCipher } from '../credentials-cipher.js';
import {
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from '../gateway-connection.repository.js';
import { ProviderRegistry } from '../provider-registry.js';

export interface CreateGatewayConnectionInput {
  provider: string;
  mode: 'test' | 'live';
  label?: string;
  credentials: unknown;
  isEnabled: boolean;
  priority: number;
  isFallback: boolean;
  supportedCurrencies?: string[];
  supportsConnectedAccounts: boolean;
}

/**
 * Adds gateway credentials for a client app. The provider adapter validates the credentials,
 * then they are encrypted before they ever reach the database. They are never returned.
 */
@Injectable()
export class CreateGatewayConnectionUseCase {
  constructor(
    private readonly connections: GatewayConnectionRepository,
    private readonly clientApps: ClientAppRepository,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    clientAppId: string,
    input: CreateGatewayConnectionInput,
    context: AuditContext,
  ): Promise<GatewayConnectionRecord> {
    const provider = this.registry.get(input.provider);
    const credentials = provider.validateCredentials(input.credentials);
    const supportedCurrencies = input.supportedCurrencies ?? [
      ...provider.capabilities().currencies,
    ];
    assertSettingsFitProvider(provider, {
      supportedCurrencies,
      supportsConnectedAccounts: input.supportsConnectedAccounts,
    });

    return this.unitOfWork.run(async () => {
      await loadClientApp(this.clientApps, clientAppId);
      const id = randomUUID();
      const connection = await this.connections.create({
        id,
        clientAppId,
        provider: provider.name,
        mode: input.mode,
        label: input.label ?? null,
        isEnabled: input.isEnabled,
        priority: input.priority,
        isFallback: input.isFallback,
        supportedCurrencies,
        supportsConnectedAccounts: input.supportsConnectedAccounts,
        credentials: this.cipher.encrypt(id, credentials),
      });
      await this.auditTrail.record({
        ...context,
        action: 'gateway_connection.created',
        entityType: 'gateway_connection',
        entityId: id,
        after: auditView(connection),
      });
      return connection;
    });
  }
}
