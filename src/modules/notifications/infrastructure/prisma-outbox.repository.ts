import { Injectable } from '@nestjs/common';
import type {
  OutboxEvent,
  Prisma,
  WebhookDelivery,
} from '../../../generated/prisma/client.js';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import {
  type NewWebhookDelivery,
  type OutboxEventRecord,
  OutboxRepository,
  type OutboxStatus,
  type Page,
  type WebhookDeliveryRecord,
} from '../application/outbox.repository.js';

@Injectable()
export class PrismaOutboxRepository extends OutboxRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  private get db() {
    return this.transactions.db;
  }

  async claimDue(
    now: Date,
    limit: number,
    leaseUntil: Date,
  ): Promise<OutboxEventRecord[]> {
    // One statement: pick due rows, skip rows another relay has locked right now, and push
    // their nextAttemptAt to the end of the lease so no other relay picks them afterwards.
    // Dates go in as ISO text with "Z" and are converted to UTC explicitly: the columns are
    // timestamps without time zone holding UTC, whatever the database session time zone is.
    const claimed = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE "outbox_events"
      SET "nextAttemptAt" = ${leaseUntil.toISOString()}::timestamptz AT TIME ZONE 'UTC',
          "updatedAt" = ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'
      WHERE "id" IN (
        SELECT "id" FROM "outbox_events"
        WHERE "status" = 'PENDING'
          AND "nextAttemptAt" <= ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'
        ORDER BY "nextAttemptAt", "createdAt"
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"`;
    if (claimed.length === 0) return [];
    const rows = await this.db.outboxEvent.findMany({
      where: { id: { in: claimed.map((row) => row.id) } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toEvent);
  }

  async recordDelivery(
    delivery: NewWebhookDelivery,
  ): Promise<WebhookDeliveryRecord> {
    const earlier = await this.db.webhookDelivery.count({
      where: { outboxEventId: delivery.outboxEventId },
    });
    const row = await this.db.webhookDelivery.create({
      data: { ...delivery, attemptNumber: earlier + 1 },
    });
    return toDelivery(row);
  }

  async markDelivered(id: string, at: Date, attempts: number): Promise<void> {
    await this.db.outboxEvent.update({
      where: { id },
      data: { status: 'DELIVERED', deliveredAt: at, attempts, lastError: null },
    });
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    error: string,
  ): Promise<void> {
    await this.db.outboxEvent.updateMany({
      where: { id, status: 'PENDING' },
      data: { attempts, nextAttemptAt, lastError: error },
    });
  }

  async markFailed(id: string, attempts: number, error: string): Promise<void> {
    await this.db.outboxEvent.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'FAILED', attempts, lastError: error },
    });
  }

  async markSkipped(id: string, reason: string): Promise<void> {
    await this.db.outboxEvent.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'SKIPPED', lastError: reason },
    });
  }

  async findById(id: string): Promise<OutboxEventRecord | null> {
    const row = await this.db.outboxEvent.findUnique({ where: { id } });
    return row ? toEvent(row) : null;
  }

  async findDeliveries(
    outboxEventId: string,
  ): Promise<WebhookDeliveryRecord[]> {
    const rows = await this.db.webhookDelivery.findMany({
      where: { outboxEventId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toDelivery);
  }

  async listEvents(filter: {
    clientAppId?: string;
    status?: OutboxStatus;
    aggregateId?: string;
    eventType?: string;
    limit: number;
    offset: number;
  }): Promise<Page<OutboxEventRecord>> {
    const where: Prisma.OutboxEventWhereInput = {
      clientAppId: filter.clientAppId,
      status: filter.status,
      aggregateId: filter.aggregateId,
      eventType: filter.eventType,
    };
    const [rows, total] = await Promise.all([
      this.db.outboxEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: filter.limit,
        skip: filter.offset,
      }),
      this.db.outboxEvent.count({ where }),
    ]);
    return { items: rows.map(toEvent), total };
  }

  async listDeliveries(filter: {
    clientAppId?: string;
    outboxEventId?: string;
    succeeded?: boolean;
    limit: number;
    offset: number;
  }): Promise<Page<WebhookDeliveryRecord>> {
    const where: Prisma.WebhookDeliveryWhereInput = {
      clientAppId: filter.clientAppId,
      outboxEventId: filter.outboxEventId,
      succeeded: filter.succeeded,
    };
    const [rows, total] = await Promise.all([
      this.db.webhookDelivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: filter.limit,
        skip: filter.offset,
      }),
      this.db.webhookDelivery.count({ where }),
    ]);
    return { items: rows.map(toDelivery), total };
  }
}

function toEvent(row: OutboxEvent): OutboxEventRecord {
  return {
    id: row.id,
    clientAppId: row.clientAppId,
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    eventType: row.eventType,
    payload: row.payload as Record<string, unknown>,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    lastError: row.lastError,
    deliveredAt: row.deliveredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toDelivery(row: WebhookDelivery): WebhookDeliveryRecord {
  return {
    id: row.id,
    outboxEventId: row.outboxEventId,
    clientAppId: row.clientAppId,
    url: row.url,
    attemptNumber: row.attemptNumber,
    isManualResend: row.isManualResend,
    succeeded: row.succeeded,
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    error: row.error,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
  };
}
