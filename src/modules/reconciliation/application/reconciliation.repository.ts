export interface ClaimedAttempt {
  id: string;
  /** Status when claimed: PENDING, or EXPIRED for the late sweep. */
  status: string;
}

/** Port: finds the payment attempts the reconciliation job should ask the gateway about. */
export abstract class ReconciliationRepository {
  /**
   * Claims up to `limit` attempts and sets their lastCheckedAt to `now`:
   * - PENDING attempts created before `createdBefore` and not checked since `checkedBefore`;
   * - late sweep: attempts WE expired (CHECKOUT_EXPIRED) of `lateSweep.providers`, whose checkout
   *   expired after `lateSweep.expiredAfter`, not checked since `lateSweep.checkedBefore`.
   * Never checked first, then oldest. FOR UPDATE SKIP LOCKED: two app instances never check the
   * same attempt in the same run.
   */
  abstract claimAttemptsToCheck(input: {
    now: Date;
    createdBefore: Date;
    checkedBefore: Date;
    limit: number;
    lateSweep: {
      providers: string[];
      expiredAfter: Date;
      checkedBefore: Date;
    };
  }): Promise<ClaimedAttempt[]>;
}
