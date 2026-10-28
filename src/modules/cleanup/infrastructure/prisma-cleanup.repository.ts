import { Injectable } from '@nestjs/common';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import { CleanupRepository } from '../application/cleanup.repository.js';

@Injectable()
export class PrismaCleanupRepository extends CleanupRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  private get db() {
    return this.transactions.db;
  }

  async deleteIdempotencyRecords(createdBefore: Date): Promise<number> {
    const { count } = await this.db.idempotencyRecord.deleteMany({
      where: { createdAt: { lt: createdBefore } },
    });
    return count;
  }

  async deleteProviderWebhookEvents(createdBefore: Date): Promise<number> {
    const { count } = await this.db.providerWebhookEvent.deleteMany({
      where: { createdAt: { lt: createdBefore } },
    });
    return count;
  }

  async deleteFinishedOutboxEvents(createdBefore: Date): Promise<number> {
    // Delivery records go with their event (onDelete: Cascade).
    const { count } = await this.db.outboxEvent.deleteMany({
      where: {
        status: { in: ['DELIVERED', 'SKIPPED'] },
        createdAt: { lt: createdBefore },
      },
    });
    return count;
  }
}
