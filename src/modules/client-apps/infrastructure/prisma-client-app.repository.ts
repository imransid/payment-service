import { Injectable } from '@nestjs/common';
import type {
  ApiKey,
  AllowedReturnOrigin,
} from '../../../generated/prisma/client.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { isUniqueViolation } from '../../../shared/infrastructure/prisma/prisma-errors.js';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import type { ClientWebhookEndpoint } from '../../../generated/prisma/client.js';
import {
  type ApiKeyRecord,
  type ClientAppRecord,
  ClientAppRepository,
  type ClientAppSummary,
  type ReturnOriginRecord,
  type StoredApiKey,
  type WebhookEndpointRecord,
} from '../application/client-app.repository.js';
import type { ApiKeyMode } from '../domain/api-key-rules.js';

const ORDER_OLDEST_FIRST = { createdAt: 'asc' } as const;

@Injectable()
export class PrismaClientAppRepository extends ClientAppRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  private get db() {
    return this.transactions.db;
  }

  async create(data: { name: string }): Promise<ClientAppRecord> {
    const row = await this.db.clientApp.create({ data: { name: data.name } });
    return { ...summary(row), apiKeys: [], returnOrigins: [] };
  }

  async findById(id: string): Promise<ClientAppRecord | null> {
    const row = await this.db.clientApp.findUnique({
      where: { id },
      include: {
        apiKeys: { orderBy: ORDER_OLDEST_FIRST },
        allowedReturnOrigins: { orderBy: ORDER_OLDEST_FIRST },
      },
    });
    if (!row) return null;
    return {
      ...summary(row),
      apiKeys: row.apiKeys.map(toApiKey),
      returnOrigins: row.allowedReturnOrigins.map(toReturnOrigin),
    };
  }

  async list(page: {
    limit: number;
    offset: number;
  }): Promise<{ items: ClientAppSummary[]; total: number }> {
    const [rows, total] = await Promise.all([
      this.db.clientApp.findMany({
        orderBy: { createdAt: 'desc' },
        take: page.limit,
        skip: page.offset,
      }),
      this.db.clientApp.count(),
    ]);
    return { items: rows.map(summary), total };
  }

  async update(
    id: string,
    patch: { name?: string; isActive?: boolean },
  ): Promise<void> {
    await this.db.clientApp.update({ where: { id }, data: patch });
  }

  async delete(id: string): Promise<void> {
    await this.db.clientApp.delete({ where: { id } });
  }

  async hasPayments(id: string): Promise<boolean> {
    return (
      (await this.db.payment.count({ where: { clientAppId: id }, take: 1 })) > 0
    );
  }

  async addApiKey(data: {
    clientAppId: string;
    mode: ApiKeyMode;
    prefix: string;
    keyHash: string;
    label: string | null;
  }): Promise<ApiKeyRecord> {
    const row = await this.db.apiKey.create({
      data: { ...data, mode: data.mode === 'live' ? 'LIVE' : 'TEST' },
    });
    return toApiKey(row);
  }

  async updateApiKey(
    id: string,
    patch: { expiresAt?: Date; revokedAt?: Date; lastUsedAt?: Date },
  ): Promise<void> {
    await this.db.apiKey.update({ where: { id }, data: patch });
  }

  async findApiKeyByPrefix(prefix: string): Promise<StoredApiKey | null> {
    const row = await this.db.apiKey.findUnique({
      where: { prefix },
      include: {
        clientApp: { select: { id: true, name: true, isActive: true } },
      },
    });
    if (!row) return null;
    return { ...toApiKey(row), keyHash: row.keyHash, clientApp: row.clientApp };
  }

  async addReturnOrigin(
    clientAppId: string,
    origin: string,
  ): Promise<ReturnOriginRecord> {
    try {
      const row = await this.db.allowedReturnOrigin.create({
        data: { clientAppId, origin },
      });
      return toReturnOrigin(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainError(
          'RETURN_ORIGIN_ALREADY_ADDED',
          `${origin} is already allowed for this client app`,
        );
      }
      throw error;
    }
  }

  async removeReturnOrigin(
    clientAppId: string,
    originId: string,
  ): Promise<ReturnOriginRecord | null> {
    const row = await this.db.allowedReturnOrigin.findFirst({
      where: { id: originId, clientAppId },
    });
    if (!row) return null;
    await this.db.allowedReturnOrigin.delete({ where: { id: row.id } });
    return toReturnOrigin(row);
  }

  async findWebhookEndpoint(
    clientAppId: string,
  ): Promise<WebhookEndpointRecord | null> {
    const row = await this.db.clientWebhookEndpoint.findUnique({
      where: { clientAppId },
    });
    return row ? toWebhookEndpoint(row) : null;
  }

  async saveWebhookEndpoint(
    endpoint: Omit<WebhookEndpointRecord, 'createdAt' | 'updatedAt'>,
  ): Promise<WebhookEndpointRecord> {
    const data = {
      url: endpoint.url,
      isEnabled: endpoint.isEnabled,
      secretCiphertext: endpoint.secret.ciphertext,
      secretIv: endpoint.secret.iv,
      secretAuthTag: endpoint.secret.authTag,
      secretKeyId: endpoint.secret.keyId,
      secretRotatedAt: endpoint.secretRotatedAt,
    };
    const row = await this.db.clientWebhookEndpoint.upsert({
      where: { clientAppId: endpoint.clientAppId },
      create: { ...data, clientAppId: endpoint.clientAppId },
      update: data,
    });
    return toWebhookEndpoint(row);
  }

  async deleteWebhookEndpoint(clientAppId: string): Promise<boolean> {
    const result = await this.db.clientWebhookEndpoint.deleteMany({
      where: { clientAppId },
    });
    return result.count > 0;
  }
}

function toWebhookEndpoint(row: ClientWebhookEndpoint): WebhookEndpointRecord {
  return {
    clientAppId: row.clientAppId,
    url: row.url,
    isEnabled: row.isEnabled,
    secret: {
      ciphertext: row.secretCiphertext,
      iv: row.secretIv,
      authTag: row.secretAuthTag,
      keyId: row.secretKeyId,
    },
    secretRotatedAt: row.secretRotatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function summary(row: {
  id: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): ClientAppSummary {
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toApiKey(row: ApiKey): ApiKeyRecord {
  return {
    id: row.id,
    clientAppId: row.clientAppId,
    mode: row.mode === 'LIVE' ? 'live' : 'test',
    prefix: row.prefix,
    label: row.label,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

function toReturnOrigin(row: AllowedReturnOrigin): ReturnOriginRecord {
  return { id: row.id, origin: row.origin, createdAt: row.createdAt };
}
