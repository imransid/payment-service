import type {
  OutboxEventRecord,
  WebhookDeliveryRecord,
} from '../application/outbox.repository.js';
import type {
  WebhookDeliveryDto,
  WebhookEventDto,
} from './webhook-event.dto.js';

export function toWebhookEventDto(event: OutboxEventRecord): WebhookEventDto {
  return {
    id: event.id,
    clientAppId: event.clientAppId,
    type: event.eventType,
    paymentId: event.aggregateId,
    status: event.status,
    attempts: event.attempts,
    nextAttemptAt: event.nextAttemptAt,
    lastError: event.lastError,
    deliveredAt: event.deliveredAt,
    data: event.payload,
    createdAt: event.createdAt,
  };
}

export function toWebhookDeliveryDto(
  delivery: WebhookDeliveryRecord,
): WebhookDeliveryDto {
  return {
    id: delivery.id,
    eventId: delivery.outboxEventId,
    clientAppId: delivery.clientAppId,
    url: delivery.url,
    attemptNumber: delivery.attemptNumber,
    isManualResend: delivery.isManualResend,
    succeeded: delivery.succeeded,
    responseStatus: delivery.responseStatus,
    responseBody: delivery.responseBody,
    error: delivery.error,
    durationMs: delivery.durationMs,
    createdAt: delivery.createdAt,
  };
}
