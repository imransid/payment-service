export const OUTBOX_STATUSES = [
  'PENDING',
  'DELIVERED',
  'FAILED',
  'SKIPPED',
] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** A domain event waiting to be (or already) sent to its client app as a webhook. */
export interface OutboxEventRecord {
  id: string;
  clientAppId: string;
  aggregateType: string;
  aggregateId: string;
  /** The name client apps see, for example "payment.succeeded". */
  eventType: string;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  /** Automatic delivery tries so far (manual resends do not count). */
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One HTTP call to a client app's webhook URL, kept for the admin API. */
export interface WebhookDeliveryRecord {
  id: string;
  outboxEventId: string;
  clientAppId: string;
  url: string;
  /** 1 for the first delivery of this event, 2 for the next, manual resends included. */
  attemptNumber: number;
  isManualResend: boolean;
  succeeded: boolean;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number;
  createdAt: Date;
}

export type NewWebhookDelivery = Omit<
  WebhookDeliveryRecord,
  'id' | 'attemptNumber' | 'createdAt'
>;

export interface Page<T> {
  items: T[];
  total: number;
}

/** Port for the outbox table and its delivery log. */
export abstract class OutboxRepository {
  /**
   * Takes up to `limit` PENDING events that are due and hides them from other relays until
   * `leaseUntil` (FOR UPDATE SKIP LOCKED), so two relays never send the same event at once.
   * If this relay crashes, the lease runs out and the events are picked up again.
   */
  abstract claimDue(
    now: Date,
    limit: number,
    leaseUntil: Date,
  ): Promise<OutboxEventRecord[]>;

  abstract recordDelivery(
    delivery: NewWebhookDelivery,
  ): Promise<WebhookDeliveryRecord>;

  abstract markDelivered(id: string, at: Date, attempts: number): Promise<void>;

  /** Only changes an event that is still PENDING (a manual resend may have delivered it meanwhile). */
  abstract scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    error: string,
  ): Promise<void>;

  /** Only changes an event that is still PENDING. */
  abstract markFailed(
    id: string,
    attempts: number,
    error: string,
  ): Promise<void>;

  /** Only changes an event that is still PENDING. */
  abstract markSkipped(id: string, reason: string): Promise<void>;

  abstract findById(id: string): Promise<OutboxEventRecord | null>;

  abstract findDeliveries(
    outboxEventId: string,
  ): Promise<WebhookDeliveryRecord[]>;

  abstract listEvents(filter: {
    clientAppId?: string;
    status?: OutboxStatus;
    aggregateId?: string;
    eventType?: string;
    limit: number;
    offset: number;
  }): Promise<Page<OutboxEventRecord>>;

  abstract listDeliveries(filter: {
    clientAppId?: string;
    outboxEventId?: string;
    succeeded?: boolean;
    limit: number;
    offset: number;
  }): Promise<Page<WebhookDeliveryRecord>>;
}
