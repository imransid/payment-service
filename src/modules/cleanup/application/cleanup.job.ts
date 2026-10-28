import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { AppConfig } from '../../../config/app-config.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { CleanupRepository } from './cleanup.repository.js';

export interface CleanupRunSummary {
  idempotencyRecords: number;
  providerWebhookEvents: number;
  outboxEvents: number;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Keeps the tables that grow with traffic small. Retention comes from config:
 * - idempotency records: IDEMPOTENCY_RETENTION_HOURS (a retry after that is a new request);
 * - raw gateway webhooks: WEBHOOK_EVENT_RETENTION_DAYS;
 * - delivered or skipped outbound webhooks: OUTBOX_RETENTION_DAYS (FAILED ones are kept for admins).
 */
@Injectable()
export class CleanupJob {
  constructor(
    private readonly repository: CleanupRepository,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CleanupJob.name);
  }

  async runOnce(): Promise<CleanupRunSummary> {
    const retention = this.config.cleanup;
    const now = this.clock.now().getTime();
    const summary: CleanupRunSummary = {
      idempotencyRecords: await this.repository.deleteIdempotencyRecords(
        new Date(now - retention.idempotencyRetentionHours * HOUR_MS),
      ),
      providerWebhookEvents: await this.repository.deleteProviderWebhookEvents(
        new Date(now - retention.webhookEventRetentionDays * DAY_MS),
      ),
      outboxEvents: await this.repository.deleteFinishedOutboxEvents(
        new Date(now - retention.outboxRetentionDays * DAY_MS),
      ),
    };
    this.logger.info(summary, 'Cleanup run');
    return summary;
  }
}
