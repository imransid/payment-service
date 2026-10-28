import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import type { ApiKeyMode } from '../../domain/api-key-rules.js';
import { normalizeReturnOrigin } from '../../domain/return-origin.js';
import { generateApiKey } from '../api-key-codec.js';
import type { IssuedApiKey } from '../client-app-lookup.js';
import {
  type ClientAppRecord,
  ClientAppRepository,
} from '../client-app.repository.js';

export interface CreateClientAppInput {
  name: string;
  initialApiKeyMode: ApiKeyMode;
  returnOrigins: string[];
}

/** Registers a client app and issues its first API key, in one transaction with the audit entry. */
@Injectable()
export class CreateClientAppUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly auditTrail: AuditTrail,
    private readonly unitOfWork: UnitOfWork,
  ) {}

  async execute(
    input: CreateClientAppInput,
    context: AuditContext,
  ): Promise<{ clientApp: ClientAppRecord; apiKey: IssuedApiKey }> {
    // Validate origins before writing anything.
    const origins = [
      ...new Set(input.returnOrigins.map(normalizeReturnOrigin)),
    ];

    return this.unitOfWork.run(async () => {
      const app = await this.repository.create({ name: input.name });
      const generated = generateApiKey(input.initialApiKeyMode);
      const apiKey = await this.repository.addApiKey({
        clientAppId: app.id,
        mode: input.initialApiKeyMode,
        prefix: generated.prefix,
        keyHash: generated.hash,
        label: 'initial',
      });
      const returnOrigins = [];
      for (const origin of origins) {
        returnOrigins.push(
          await this.repository.addReturnOrigin(app.id, origin),
        );
      }

      const clientApp: ClientAppRecord = {
        ...app,
        apiKeys: [apiKey],
        returnOrigins,
      };
      await this.auditTrail.record({
        ...context,
        action: 'client_app.created',
        entityType: 'client_app',
        entityId: app.id,
        after: clientApp,
      });
      return { clientApp, apiKey: { ...apiKey, key: generated.key } };
    });
  }
}
