import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { AppConfig } from '../../../config/app-config.js';
import { UnitOfWork } from '../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { WebhookEndpointReader } from '../../client-apps/application/webhook-endpoint-reader.js';
import {
  OutboxRepository,
  type OutboxEventRecord,
} from './outbox.repository.js';
import { retryDelaySeconds } from './retry-schedule.js';
import { toWebhookBody, WebhookSender } from './webhook-sender.js';

export interface RelayRunSummary {
  claimed: number;
  delivered: number;
  retried: number;
  failed: number;
  skipped: number;
  errors: number;
}

type Outcome = 'delivered' | 'retried' | 'failed' | 'skipped';

/** Extra lease time on top of the sending time, so a slow run never loses its claim. */
const LEASE_MARGIN_MS = 60_000;

/**
 * The outbox relay: sends due outbox events to their client apps as signed webhooks.
 * A job class with one method, runOnce(), so the scheduler (or a queue worker later, or a test)
 * decides when it runs. Events are sent one by one; each result is recorded as a delivery.
 */
@Injectable()
export class OutboxRelay {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly endpoints: WebhookEndpointReader,
    private readonly sender: WebhookSender,
    private readonly unitOfWork: UnitOfWork,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OutboxRelay.name);
  }

  async runOnce(): Promise<RelayRunSummary> {
    const { batchSize, webhookTimeoutMs } = this.config.outbox;
    const now = this.clock.now();
    // The claim must outlive the slowest possible run: every event timing out, one by one.
    const leaseUntil = new Date(
      now.getTime() + batchSize * webhookTimeoutMs + LEASE_MARGIN_MS,
    );
    const events = await this.outbox.claimDue(now, batchSize, leaseUntil);
    const summary: RelayRunSummary = {
      claimed: events.length,
      delivered: 0,
      retried: 0,
      failed: 0,
      skipped: 0,
      errors: 0,
    };
    for (const event of events) {
      try {
        summary[await this.deliver(event)] += 1;
      } catch (error) {
        // Unexpected (database down, secret cannot be decrypted). The event keeps its lease
        // and is tried again when the lease runs out.
        summary.errors += 1;
        this.logger.error(
          { err: error, outboxEventId: event.id },
          'Could not process outbox event',
        );
      }
    }
    if (events.length > 0) this.logger.info(summary, 'Outbox relay run');
    return summary;
  }

  private async deliver(event: OutboxEventRecord): Promise<Outcome> {
    const endpoint = await this.endpoints.getForDelivery(event.clientAppId);
    if (!endpoint || !endpoint.isEnabled) {
      await this.outbox.markSkipped(
        event.id,
        endpoint
          ? 'The webhook endpoint is paused'
          : 'The client app has no webhook endpoint',
      );
      return 'skipped';
    }

    const result = await this.sender.send({
      url: endpoint.url,
      signingSecret: endpoint.signingSecret,
      eventId: event.id,
      body: toWebhookBody(event),
    });
    const attempts = event.attempts + 1;
    const finishedAt = this.clock.now();

    return this.unitOfWork.run(async () => {
      await this.outbox.recordDelivery({
        outboxEventId: event.id,
        clientAppId: event.clientAppId,
        url: endpoint.url,
        isManualResend: false,
        succeeded: result.succeeded,
        responseStatus: result.responseStatus,
        responseBody: result.responseBody,
        error: result.error,
        durationMs: result.durationMs,
      });
      if (result.succeeded) {
        await this.outbox.markDelivered(event.id, finishedAt, attempts);
        return 'delivered';
      }
      const error = result.error ?? 'Delivery failed';
      if (attempts >= this.config.outbox.maxAttempts) {
        await this.outbox.markFailed(event.id, attempts, error);
        return 'failed';
      }
      const retryAt = new Date(
        finishedAt.getTime() + retryDelaySeconds(attempts) * 1000,
      );
      await this.outbox.scheduleRetry(event.id, attempts, retryAt, error);
      return 'retried';
    });
  }
}
