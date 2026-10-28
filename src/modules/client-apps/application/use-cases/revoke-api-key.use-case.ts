import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { findApiKey, loadClientApp } from '../client-app-lookup.js';
import {
  type ApiKeyRecord,
  ClientAppRepository,
} from '../client-app.repository.js';

/** Switches a key off immediately. It can never be switched back on: issue a new one instead. */
@Injectable()
export class RevokeApiKeyUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    clientAppId: string,
    apiKeyId: string,
    context: AuditContext,
  ): Promise<ApiKeyRecord> {
    return this.unitOfWork.run(async () => {
      const app = await loadClientApp(this.repository, clientAppId);
      const current = findApiKey(app, apiKeyId);
      if (current.revokedAt) {
        throw new DomainError(
          'API_KEY_ALREADY_REVOKED',
          'This key is already revoked',
        );
      }
      const revokedAt = this.clock.now();
      await this.repository.updateApiKey(current.id, { revokedAt });
      const after = { ...current, revokedAt };
      await this.auditTrail.record({
        ...context,
        action: 'api_key.revoked',
        entityType: 'api_key',
        entityId: current.id,
        before: current,
        after,
      });
      return after;
    });
  }
}
