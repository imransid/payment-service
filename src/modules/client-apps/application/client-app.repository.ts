import type { EncryptedValue } from '../../../shared/application/encrypted-value.js';
import type { ApiKeyMode } from '../domain/api-key-rules.js';

export interface ApiKeyRecord {
  id: string;
  clientAppId: string;
  mode: ApiKeyMode;
  prefix: string;
  label: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface ReturnOriginRecord {
  id: string;
  origin: string;
  createdAt: Date;
}

export interface ClientAppSummary {
  id: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClientAppRecord extends ClientAppSummary {
  apiKeys: ApiKeyRecord[];
  returnOrigins: ReturnOriginRecord[];
}

/** Where outbound webhooks of a client app go. The signing secret stays encrypted here. */
export interface WebhookEndpointRecord {
  clientAppId: string;
  url: string;
  isEnabled: boolean;
  secret: EncryptedValue;
  secretRotatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** An API key as stored, with its hash and owner. Only the authentication use case sees this. */
export interface StoredApiKey extends ApiKeyRecord {
  keyHash: string;
  clientApp: { id: string; name: string; isActive: boolean };
}

/**
 * Port: how the client-apps use cases read and write their data.
 * Implemented with Prisma in infrastructure/. Joins the current UnitOfWork transaction.
 */
export abstract class ClientAppRepository {
  abstract create(data: { name: string }): Promise<ClientAppRecord>;
  abstract findById(id: string): Promise<ClientAppRecord | null>;
  abstract list(page: {
    limit: number;
    offset: number;
  }): Promise<{ items: ClientAppSummary[]; total: number }>;
  abstract update(
    id: string,
    patch: { name?: string; isActive?: boolean },
  ): Promise<void>;
  abstract delete(id: string): Promise<void>;
  abstract hasPayments(id: string): Promise<boolean>;

  abstract addApiKey(data: {
    clientAppId: string;
    mode: ApiKeyMode;
    prefix: string;
    keyHash: string;
    label: string | null;
  }): Promise<ApiKeyRecord>;
  abstract updateApiKey(
    id: string,
    patch: { expiresAt?: Date; revokedAt?: Date; lastUsedAt?: Date },
  ): Promise<void>;
  abstract findApiKeyByPrefix(prefix: string): Promise<StoredApiKey | null>;

  /** Throws DomainError RETURN_ORIGIN_ALREADY_ADDED if the origin is already listed. */
  abstract addReturnOrigin(
    clientAppId: string,
    origin: string,
  ): Promise<ReturnOriginRecord>;
  abstract removeReturnOrigin(
    clientAppId: string,
    originId: string,
  ): Promise<ReturnOriginRecord | null>;

  abstract findWebhookEndpoint(
    clientAppId: string,
  ): Promise<WebhookEndpointRecord | null>;
  abstract saveWebhookEndpoint(
    endpoint: Omit<WebhookEndpointRecord, 'createdAt' | 'updatedAt'>,
  ): Promise<WebhookEndpointRecord>;
  abstract deleteWebhookEndpoint(clientAppId: string): Promise<boolean>;
}
