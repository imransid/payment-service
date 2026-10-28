import { DomainError } from '../../../shared/domain/domain-error.js';
import type {
  ApiKeyRecord,
  ClientAppRecord,
  ClientAppRepository,
} from './client-app.repository.js';

export async function loadClientApp(
  repository: ClientAppRepository,
  id: string,
): Promise<ClientAppRecord> {
  const app = await repository.findById(id);
  if (!app) {
    throw new DomainError('CLIENT_APP_NOT_FOUND', 'Client app not found');
  }
  return app;
}

export function findApiKey(
  app: ClientAppRecord,
  apiKeyId: string,
): ApiKeyRecord {
  const key = app.apiKeys.find((candidate) => candidate.id === apiKeyId);
  if (!key) {
    throw new DomainError(
      'API_KEY_NOT_FOUND',
      'API key not found for this client app',
    );
  }
  return key;
}

/** An issued key: the stored record plus the full key, which is shown only this once. */
export interface IssuedApiKey extends ApiKeyRecord {
  key: string;
}
