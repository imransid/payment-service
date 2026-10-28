import { Injectable } from '@nestjs/common';
import type { GatewayConnection } from '../../../generated/prisma/client.js';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import {
  type GatewayConnectionChanges,
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from '../application/gateway-connection.repository.js';

@Injectable()
export class PrismaGatewayConnectionRepository extends GatewayConnectionRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  private get db() {
    return this.transactions.db;
  }

  async create(
    data: Omit<GatewayConnectionRecord, 'createdAt' | 'updatedAt'>,
  ): Promise<GatewayConnectionRecord> {
    const row = await this.db.gatewayConnection.create({
      data: {
        id: data.id,
        clientAppId: data.clientAppId,
        provider: data.provider,
        mode: data.mode === 'live' ? 'LIVE' : 'TEST',
        label: data.label,
        isEnabled: data.isEnabled,
        priority: data.priority,
        isFallback: data.isFallback,
        supportedCurrencies: [...data.supportedCurrencies],
        supportsConnectedAccounts: data.supportsConnectedAccounts,
        ...credentialColumns(data.credentials),
      },
    });
    return toRecord(row);
  }

  async findById(id: string): Promise<GatewayConnectionRecord | null> {
    const row = await this.db.gatewayConnection.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async findForClientApp(
    clientAppId: string,
    id: string,
  ): Promise<GatewayConnectionRecord | null> {
    const row = await this.db.gatewayConnection.findFirst({
      where: { id, clientAppId },
    });
    return row ? toRecord(row) : null;
  }

  async listForClientApp(
    clientAppId: string,
  ): Promise<GatewayConnectionRecord[]> {
    const rows = await this.db.gatewayConnection.findMany({
      where: { clientAppId },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(toRecord);
  }

  async update(
    id: string,
    changes: GatewayConnectionChanges,
  ): Promise<GatewayConnectionRecord> {
    const { credentials, ...settings } = changes;
    const row = await this.db.gatewayConnection.update({
      where: { id },
      data: {
        ...settings,
        ...(credentials ? credentialColumns(credentials) : {}),
      },
    });
    return toRecord(row);
  }

  async delete(id: string): Promise<void> {
    await this.db.gatewayConnection.delete({ where: { id } });
  }

  async hasAttempts(id: string): Promise<boolean> {
    return (
      (await this.db.paymentAttempt.count({
        where: { gatewayConnectionId: id },
        take: 1,
      })) > 0
    );
  }
}

function credentialColumns(
  credentials: GatewayConnectionRecord['credentials'],
) {
  return {
    credentialsCiphertext: credentials.ciphertext,
    credentialsIv: credentials.iv,
    credentialsAuthTag: credentials.authTag,
    credentialsKeyId: credentials.keyId,
  };
}

function toRecord(row: GatewayConnection): GatewayConnectionRecord {
  return {
    id: row.id,
    clientAppId: row.clientAppId,
    provider: row.provider,
    mode: row.mode === 'LIVE' ? 'live' : 'test',
    label: row.label,
    isEnabled: row.isEnabled,
    priority: row.priority,
    isFallback: row.isFallback,
    supportedCurrencies: row.supportedCurrencies,
    supportsConnectedAccounts: row.supportsConnectedAccounts,
    credentials: {
      ciphertext: row.credentialsCiphertext,
      iv: row.credentialsIv,
      authTag: row.credentialsAuthTag,
      keyId: row.credentialsKeyId,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
