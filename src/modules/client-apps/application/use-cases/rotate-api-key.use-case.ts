import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import {
  assertCanAddKey,
  assertCanRotate,
} from '../../domain/api-key-rules.js';
import { generateApiKey } from '../api-key-codec.js';
import {
  findApiKey,
  type IssuedApiKey,
  loadClientApp,
} from '../client-app-lookup.js';
import {
  type ApiKeyRecord,
  ClientAppRepository,
} from '../client-app.repository.js';

/**
 * Rotation without downtime: a new key is issued, and the old one keeps working for a grace period
 * (default 24 hours) so the client app can switch over. Both keys work during that time.
 */
@Injectable()
export class RotateApiKeyUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    clientAppId: string,
    apiKeyId: string,
    input: { graceHours: number },
    context: AuditContext,
  ): Promise<{ newApiKey: IssuedApiKey; previousApiKey: ApiKeyRecord }> {
    return this.unitOfWork.run(async () => {
      const now = this.clock.now();
      const app = await loadClientApp(this.repository, clientAppId);
      const current = findApiKey(app, apiKeyId);
      assertCanRotate(current, now);
      assertCanAddKey(app.apiKeys, current.mode, now);

      const expiresAt = new Date(now.getTime() + input.graceHours * 3_600_000);
      await this.repository.updateApiKey(current.id, { expiresAt });
      const generated = generateApiKey(current.mode);
      const newKey = await this.repository.addApiKey({
        clientAppId,
        mode: current.mode,
        prefix: generated.prefix,
        keyHash: generated.hash,
        label: current.label,
      });
      const previousApiKey = { ...current, expiresAt };

      await this.auditTrail.record({
        ...context,
        action: 'api_key.rotated',
        entityType: 'api_key',
        entityId: current.id,
        before: current,
        after: { previous: previousApiKey, new: newKey },
      });
      return { newApiKey: { ...newKey, key: generated.key }, previousApiKey };
    });
  }
}
