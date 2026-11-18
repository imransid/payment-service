import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { ProviderRegistry } from '../provider-registry.js';
import {
  type ProviderSettingRecord,
  ProviderSettingsRepository,
} from '../provider-settings.repository.js';

/**
 * The deployment-wide kill switch for one gateway. Off: new payments of every app skip its
 * connections (the next connection by priority takes over). Old payments keep using it for
 * status checks, webhooks and refunds, because money may already have moved.
 * Affects every client app, so the admin must name themselves (x-admin-actor). Audit logged.
 */
@Injectable()
export class SetProviderStatusUseCase {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly settings: ProviderSettingsRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  execute(
    provider: string,
    input: { enabled: boolean; reason?: string },
    context: AuditContext,
  ): Promise<ProviderSettingRecord> {
    if (!this.registry.has(provider)) {
      throw new DomainError(
        'PROVIDER_NOT_FOUND',
        `"${provider}" is not an available payment provider`,
      );
    }
    if (context.actor === 'admin') {
      throw new DomainError(
        'ADMIN_ACTOR_REQUIRED',
        'This change affects every client app: name yourself in the x-admin-actor header',
      );
    }
    return this.unitOfWork.run(async () => {
      const before = (await this.settings.list()).find(
        (setting) => setting.provider === provider,
      );
      const after = await this.settings.save(
        provider,
        input.enabled,
        input.enabled ? null : (input.reason ?? null),
      );
      await this.auditTrail.record({
        ...context,
        action: input.enabled ? 'provider.enabled' : 'provider.disabled',
        entityType: 'provider',
        entityId: provider,
        before: {
          isEnabled: before?.isEnabled ?? true,
          reason: before?.reason ?? null,
        },
        after: { isEnabled: after.isEnabled, reason: after.reason },
      });
      return after;
    });
  }
}
