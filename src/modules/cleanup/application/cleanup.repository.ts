/**
 * Port: deletes rows that are only kept for a while. Each method returns how many rows went.
 * Never touches payments, refunds, attempts or the audit log: those are business records.
 */
export abstract class CleanupRepository {
  /** Idempotency records (any status) created before the cutoff. */
  abstract deleteIdempotencyRecords(createdBefore: Date): Promise<number>;

  /** Raw gateway webhooks (provider_webhook_events) received before the cutoff. */
  abstract deleteProviderWebhookEvents(createdBefore: Date): Promise<number>;

  /** DELIVERED and SKIPPED outbound webhooks (with their delivery records). FAILED ones stay. */
  abstract deleteFinishedOutboxEvents(createdBefore: Date): Promise<number>;
}
