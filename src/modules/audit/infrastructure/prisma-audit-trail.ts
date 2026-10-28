import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import {
  type AuditEntry,
  type AuditLogRecord,
  AuditTrail,
} from '../application/audit-trail.js';
import { maskSecrets } from './mask-secrets.js';

@Injectable()
export class PrismaAuditTrail extends AuditTrail {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  async record(entry: AuditEntry): Promise<void> {
    await this.transactions.db.auditLog.create({
      data: {
        actor: entry.actor,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        before: toJson(entry.before),
        after: toJson(entry.after),
        correlationId: entry.correlationId ?? null,
      },
    });
  }

  async list(filter: {
    entityType?: string;
    entityId?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: AuditLogRecord[]; total: number }> {
    const where = {
      ...(filter.entityType ? { entityType: filter.entityType } : {}),
      ...(filter.entityId ? { entityId: filter.entityId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.transactions.db.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: filter.limit,
        skip: filter.offset,
      }),
      this.transactions.db.auditLog.count({ where }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        actor: row.actor,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId ?? undefined,
        before: row.before ?? undefined,
        after: row.after ?? undefined,
        correlationId: row.correlationId ?? undefined,
        createdAt: row.createdAt,
      })),
    };
  }
}

function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  return value === undefined
    ? undefined
    : (maskSecrets(value) as Prisma.InputJsonValue);
}
