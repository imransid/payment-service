import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import {
  type ApiKeyMode,
  assertCanAddKey,
} from '../../domain/api-key-rules.js';
import { generateApiKey } from '../api-key-codec.js';
import { type IssuedApiKey, loadClientApp } from '../client-app-lookup.js';
import { ClientAppRepository } from '../client-app.repository.js';

/** Issues an extra API key. The full key is returned once; only its hash is stored. */
@Injectable()
export class IssueApiKeyUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    clientAppId: string,
    input: { mode: ApiKeyMode; label?: string },
    context: AuditContext,
  ): Promise<IssuedApiKey> {
    return this.unitOfWork.run(async () => {
      const app = await loadClientApp(this.repository, clientAppId);
      assertCanAddKey(app.apiKeys, input.mode, this.clock.now());

      const generated = generateApiKey(input.mode);
      const apiKey = await this.repository.addApiKey({
        clientAppId,
        mode: input.mode,
        prefix: generated.prefix,
        keyHash: generated.hash,
        label: input.label ?? null,
      });
      await this.auditTrail.record({
        ...context,
        action: 'api_key.issued',
        entityType: 'api_key',
        entityId: apiKey.id,
        after: apiKey,
      });
      return { ...apiKey, key: generated.key };
    });
  }
}
