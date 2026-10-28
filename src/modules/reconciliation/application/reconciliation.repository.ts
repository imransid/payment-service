/** Port: finds the payment attempts the reconciliation job should ask the gateway about. */
export abstract class ReconciliationRepository {
  /**
   * Claims up to `limit` PENDING attempts created before `createdBefore` and not checked since
   * `checkedBefore` (never checked first, then oldest), and sets their lastCheckedAt to `now`.
   * FOR UPDATE SKIP LOCKED: two app instances never check the same attempt in the same run, and
   * a claimed attempt is not claimed again until the recheck interval has passed.
   */
  abstract claimAttemptsToCheck(input: {
    now: Date;
    createdBefore: Date;
    checkedBefore: Date;
    limit: number;
  }): Promise<string[]>;
}
