import { Injectable } from '@nestjs/common';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import { ReconciliationRepository } from '../application/reconciliation.repository.js';

@Injectable()
export class PrismaReconciliationRepository extends ReconciliationRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  async claimAttemptsToCheck(input: {
    now: Date;
    createdBefore: Date;
    checkedBefore: Date;
    limit: number;
  }): Promise<string[]> {
    // Same pattern as the outbox claim: one statement picks, locks (skipping rows another
    // instance holds) and stamps lastCheckedAt, which keeps the rows out of the next claims.
    // Dates go in as ISO text and are converted to UTC explicitly (columns hold UTC).
    const rows = await this.transactions.db.$queryRaw<{ id: string }[]>`
      UPDATE "payment_attempts"
      SET "lastCheckedAt" = ${input.now.toISOString()}::timestamptz AT TIME ZONE 'UTC'
      WHERE "id" IN (
        SELECT "id" FROM "payment_attempts"
        WHERE "status" = 'PENDING'
          AND "createdAt" <= ${input.createdBefore.toISOString()}::timestamptz AT TIME ZONE 'UTC'
          AND (
            "lastCheckedAt" IS NULL
            OR "lastCheckedAt" <= ${input.checkedBefore.toISOString()}::timestamptz AT TIME ZONE 'UTC'
          )
        ORDER BY "lastCheckedAt" ASC NULLS FIRST, "createdAt" ASC
        LIMIT ${input.limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"`;
    return rows.map((row) => row.id);
  }
}
