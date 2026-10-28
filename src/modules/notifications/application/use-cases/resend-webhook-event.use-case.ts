import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import { WebhookEndpointReader } from '../../../client-apps/application/webhook-endpoint-reader.js';
import {
  OutboxRepository,
  type OutboxEventRecord,
  type WebhookDeliveryRecord,
} from '../outbox.repository.js';
import { toWebhookBody, WebhookSender } from '../webhook-sender.js';

/**
 * Admin action: send one event again, right now, whatever its status (DELIVERED, FAILED,
 * SKIPPED or still PENDING). Same event id and body, fresh timestamp and signature.
 * A success marks the event DELIVERED; a failure changes nothing but is recorded.
 */
@Injectable()
export class ResendWebhookEventUseCase {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly endpoints: WebhookEndpointReader,
    private readonly sender: WebhookSender,
    private readonly unitOfWork: UnitOfWork,
    private readonly auditTrail: AuditTrail,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    eventId: string,
    context: AuditContext,
  ): Promise<{ event: OutboxEventRecord; delivery: WebhookDeliveryRecord }> {
    const event = await this.outbox.findById(eventId);
    if (!event) {
      throw new DomainError(
        'WEBHOOK_EVENT_NOT_FOUND',
        'No webhook event with this id',
      );
    }
    const endpoint = await this.endpoints.getForDelivery(event.clientAppId);
    if (!endpoint) {
      throw new DomainError(
        'NO_WEBHOOK_ENDPOINT',
        'This client app has no webhook endpoint. Set one first.',
      );
    }
    if (!endpoint.isEnabled) {
      throw new DomainError(
        'WEBHOOK_ENDPOINT_DISABLED',
        'The webhook endpoint of this client app is paused. Enable it first.',
      );
    }

    // Sent outside the transaction: never keep a database transaction open during an HTTP call.
    const result = await this.sender.send({
      url: endpoint.url,
      signingSecret: endpoint.signingSecret,
      eventId: event.id,
      body: toWebhookBody(event),
    });

    return this.unitOfWork.run(async () => {
      const delivery = await this.outbox.recordDelivery({
        outboxEventId: event.id,
        clientAppId: event.clientAppId,
        url: endpoint.url,
        isManualResend: true,
        succeeded: result.succeeded,
        responseStatus: result.responseStatus,
        responseBody: result.responseBody,
        error: result.error,
        durationMs: result.durationMs,
      });
      if (result.succeeded) {
        await this.outbox.markDelivered(
          event.id,
          this.clock.now(),
          event.attempts,
        );
      }
      await this.auditTrail.record({
        ...context,
        action: 'webhook_event.resent',
        entityType: 'webhook_event',
        entityId: event.id,
        before: { status: event.status },
        after: {
          deliveryId: delivery.id,
          succeeded: delivery.succeeded,
          responseStatus: delivery.responseStatus,
        },
      });
      const updated = (await this.outbox.findById(event.id)) ?? event;
      return { event: updated, delivery };
    });
  }
}
