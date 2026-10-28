import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  type IdempotencyBegin,
  IdempotencyStore,
} from '../../application/idempotency-store.js';
import { isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Prisma implementation. The unique index on (clientAppId, key) makes two concurrent requests
 * with the same key safe: only one insert wins, the other sees IN_PROGRESS.
 * Uses PrismaService directly (not the request's transaction): the record must stay even when
 * the request's own work rolls back.
 */
@Injectable()
export class PrismaIdempotencyStore extends IdempotencyStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async begin(
    clientAppId: string,
    key: string,
    requestHash: string,
  ): Promise<IdempotencyBegin> {
    try {
      const record = await this.prisma.idempotencyRecord.create({
        data: { clientAppId, key, requestHash },
      });
      return { kind: 'new', recordId: record.id };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { clientAppId_key: { clientAppId, key } },
    });
    if (!existing) {
      // Released between our insert and this read: treat as a request still running.
      return { kind: 'in_progress' };
    }
    if (existing.requestHash !== requestHash) return { kind: 'mismatch' };
    if (existing.status === 'IN_PROGRESS' || existing.responseStatus === null) {
      return { kind: 'in_progress' };
    }
    return {
      kind: 'replay',
      status: existing.responseStatus,
      body: existing.responseBody,
    };
  }

  async complete(
    recordId: string,
    status: number,
    body: unknown,
  ): Promise<void> {
    await this.prisma.idempotencyRecord.update({
      where: { id: recordId },
      data: {
        status: 'COMPLETED',
        responseStatus: status,
        responseBody: (body ?? null) as Prisma.InputJsonValue,
      },
    });
  }

  async release(recordId: string): Promise<void> {
    await this.prisma.idempotencyRecord.deleteMany({ where: { id: recordId } });
  }
}
