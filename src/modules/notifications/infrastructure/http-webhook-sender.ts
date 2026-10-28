import { Inject, Injectable } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import {
  HttpClient,
  HttpTransportError,
} from '../../../shared/infrastructure/http/http-client.js';
import {
  EVENT_ID_HEADER,
  SIGNATURE_HEADER,
  signWebhook,
  TIMESTAMP_HEADER,
} from '../application/webhook-signature.js';
import {
  type WebhookMessage,
  WebhookSender,
  type WebhookSendResult,
} from '../application/webhook-sender.js';

const USER_AGENT = 'payment-service-webhooks/1';
const RESPONSE_PREVIEW_LENGTH = 1000;

/**
 * Sends one signed webhook over HTTP.
 * - Signs `${timestamp}.${body}` with the client app's secret (see webhook-signature.ts).
 * - Never follows redirects: a 3xx is a failure, so a moved URL cannot silently send events elsewhere.
 * - Never retried here (POST): the relay decides when to try again.
 */
@Injectable()
export class HttpWebhookSender extends WebhookSender {
  constructor(
    private readonly http: HttpClient,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super();
  }

  async send(message: WebhookMessage): Promise<WebhookSendResult> {
    const timestamp = Math.floor(this.clock.now().getTime() / 1000);
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    try {
      const response = await this.http.send({
        method: 'POST',
        url: message.url,
        headers: {
          [SIGNATURE_HEADER]: signWebhook(
            message.signingSecret,
            timestamp,
            message.body,
          ),
          [TIMESTAMP_HEADER]: String(timestamp),
          [EVENT_ID_HEADER]: message.eventId,
          'user-agent': USER_AGENT,
        },
        body: message.body,
        followRedirects: false,
        timeoutMs: this.config.outbox.webhookTimeoutMs,
      });
      const succeeded = response.status >= 200 && response.status < 300;
      return {
        succeeded,
        responseStatus: response.status,
        responseBody: preview(response.body),
        error: succeeded ? null : describeStatus(response.status),
        durationMs: elapsed(),
      };
    } catch (error) {
      return {
        succeeded: false,
        responseStatus: null,
        responseBody: null,
        error:
          error instanceof HttpTransportError
            ? error.message
            : 'Could not send the webhook',
        durationMs: elapsed(),
      };
    }
  }
}

function describeStatus(status: number): string {
  return status >= 300 && status < 400
    ? `HTTP ${status}: redirects are not followed, set the final URL`
    : `HTTP ${status}`;
}

function preview(body: unknown): string | null {
  if (body === null || body === undefined) return null;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return text.slice(0, RESPONSE_PREVIEW_LENGTH);
}
