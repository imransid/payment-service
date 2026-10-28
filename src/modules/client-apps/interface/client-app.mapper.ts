import type { IssuedApiKey } from '../application/client-app-lookup.js';
import type {
  ApiKeyRecord,
  ClientAppRecord,
  ClientAppSummary,
} from '../application/client-app.repository.js';
import { apiKeyStatus } from '../domain/api-key-rules.js';
import type {
  ApiKeyDto,
  ClientAppDto,
  ClientAppSummaryDto,
  IssuedApiKeyDto,
} from './client-app.dto.js';

// Mappers build response DTOs field by field, so a new field on a record (for example a hash)
// can never leak into a response by accident.

export function toApiKeyDto(key: ApiKeyRecord, now: Date): ApiKeyDto {
  return {
    id: key.id,
    mode: key.mode,
    prefix: key.prefix,
    label: key.label,
    status: apiKeyStatus(key, now),
    lastUsedAt: key.lastUsedAt,
    expiresAt: key.expiresAt,
    revokedAt: key.revokedAt,
    createdAt: key.createdAt,
  };
}

export function toIssuedApiKeyDto(
  key: IssuedApiKey,
  now: Date,
): IssuedApiKeyDto {
  return Object.assign(toApiKeyDto(key, now), { key: key.key });
}

export function toClientAppSummaryDto(
  app: ClientAppSummary,
): ClientAppSummaryDto {
  return {
    id: app.id,
    name: app.name,
    isActive: app.isActive,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
  };
}

export function toClientAppDto(app: ClientAppRecord, now: Date): ClientAppDto {
  return Object.assign(toClientAppSummaryDto(app), {
    apiKeys: app.apiKeys.map((key) => toApiKeyDto(key, now)),
    returnOrigins: app.returnOrigins.map(({ id, origin, createdAt }) => ({
      id,
      origin,
      createdAt,
    })),
  });
}
