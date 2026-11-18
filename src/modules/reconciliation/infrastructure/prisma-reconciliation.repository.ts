import { Injectable } from '@nestjs/common';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import {
  type ClaimedAttempt,
  ReconciliationRepository,
} from '../application/reconciliation.repository.js';

@Injectable()
export class PrismaReconciliationRepository extends ReconciliationRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  claimAttemptsToCheck(
    input: Parameters<ReconciliationRepository['claimAttemptsToCheck']>[0],
  ): Promise<ClaimedAttempt[]> {
    const utc = (date: Date) => date.toISOString();
    const { lateSweep } = input;
    // Same pattern as the outbox claim: one statement picks, locks (skipping rows another
    // instance holds) and stamps lastCheckedAt, which keeps the rows out of the next claims.
    // Dates go in as ISO text and are converted to UTC explicitly (columns hold UTC).
    return this.transactions.db.$queryRaw<ClaimedAttempt[]>`
      UPDATE "payment_attempts"
      SET "lastCheckedAt" = ${utc(input.now)}::timestamptz AT TIME ZONE 'UTC'
      WHERE "id" IN (
        SELECT "id" FROM "payment_attempts"
        WHERE (
          "status" = 'PENDING'
          AND "createdAt" <= ${utc(input.createdBefore)}::timestamptz AT TIME ZONE 'UTC'
          AND (
            "lastCheckedAt" IS NULL
            OR "lastCheckedAt" <= ${utc(input.checkedBefore)}::timestamptz AT TIME ZONE 'UTC'
          )
        ) OR (
          "status" = 'EXPIRED'
          AND "failureCode" = 'CHECKOUT_EXPIRED'
          AND "provider" = ANY(${lateSweep.providers}::text[])
          AND "expiresAt" >= ${utc(lateSweep.expiredAfter)}::timestamptz AT TIME ZONE 'UTC'
          AND (
            "lastCheckedAt" IS NULL
            OR "lastCheckedAt" <= ${utc(lateSweep.checkedBefore)}::timestamptz AT TIME ZONE 'UTC'
          )
        )
        ORDER BY "lastCheckedAt" ASC NULLS FIRST, "createdAt" ASC
        LIMIT ${input.limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "status"::text AS "status"`;
  }
}
