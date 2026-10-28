import type { OutboxEventRecord } from './outbox.repository.js';

export interface WebhookMessage {
  url: string;
  signingSecret: string;
  eventId: string;
  /** The exact JSON text to send and sign. */
  body: string;
}

export interface WebhookSendResult {
  /** True only for a 2xx answer. Redirects, 4xx, 5xx, timeouts and network errors are failures. */
  succeeded: boolean;
  responseStatus: number | null;
  /** The start of the client app's answer, for debugging in the admin API. */
  responseBody: string | null;
  error: string | null;
  durationMs: number;
}

/** Port: sends one signed webhook. The HTTP version lives in infrastructure. */
export abstract class WebhookSender {
  abstract send(message: WebhookMessage): Promise<WebhookSendResult>;
}

/**
 * The body every client app receives: { id, type, createdAt, data }.
 * `id` is the outbox event id (also in x-payment-event-id): the same event keeps the same id
 * on every retry and resend, so client apps can ignore duplicates.
 */
export function toWebhookBody(event: OutboxEventRecord): string {
  return JSON.stringify({
    id: event.id,
    type: event.eventType,
    createdAt: event.createdAt.toISOString(),
    data: event.payload,
  });
}
