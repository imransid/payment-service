import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { CredentialsCipher } from '../../gateways/application/credentials-cipher.js';
import {
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from '../../gateways/application/gateway-connection.repository.js';
import type {
  PaymentProviderPort,
  WebhookHeaders,
} from '../../gateways/application/payment-provider.port.js';
import { ProviderRegistry } from '../../gateways/application/provider-registry.js';
import { ProviderRequestError } from '../../gateways/application/provider-request.error.js';
import { PaymentStatusSync } from '../../payments/application/payment-status-sync.js';
import { PaymentRepository } from '../../payments/domain/payment.repository.js';
import { ProviderWebhookEventRepository } from './provider-webhook-event.repository.js';

export interface IncomingWebhook {
  provider: string;
  /** From the URL. Absent for gateways with one webhook URL per merchant account (Telr). */
  connectionId?: string;
  rawBody: Buffer;
  headers: WebhookHeaders;
  body: unknown;
}

export type WebhookResult = 'processed' | 'ignored' | 'duplicate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Spec 8.6. Steps, in this order:
 * 1. Find the connection: named in the URL, or (per-account-url gateways) the connection of the
 *    attempt whose order reference is in the body. Nothing in the body is trusted yet.
 * 2. Store the delivery (personal data the adapter does not need is dropped first).
 * 3. Verify the signature with that connection's credentials (invalid: 401, logged).
 * 4. Skip events already handled (the gateway's duplicate status: 409 or 200).
 * 5. Match our attempt by the order reference, and only for this connection.
 * 6. Second check: ask the gateway for the real status (PaymentStatusSync), then apply it.
 *    The webhook itself never moves money states: it only triggers the check.
 */
@Injectable()
export class HandleProviderWebhookUseCase {
  constructor(
    private readonly events: ProviderWebhookEventRepository,
    private readonly connections: GatewayConnectionRepository,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    private readonly payments: PaymentRepository,
    private readonly sync: PaymentStatusSync,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(HandleProviderWebhookUseCase.name);
  }

  async execute(input: IncomingWebhook): Promise<WebhookResult> {
    const adapter = this.registry.has(input.provider)
      ? this.registry.get(input.provider)
      : undefined;
    const connection = await this.findConnection(input, adapter);
    const eventId = await this.events.record({
      provider: input.provider,
      gatewayConnectionId: connection?.id ?? null,
      payload: adapter?.sanitizeWebhookPayload?.(input.body) ?? input.body,
    });

    if (!connection || !adapter || connection.provider !== input.provider) {
      await this.events.markRejected(eventId, 'Unknown webhook endpoint', null);
      throw new DomainError(
        'WEBHOOK_ENDPOINT_NOT_FOUND',
        'Unknown webhook endpoint',
      );
    }

    const provider = adapter;
    const credentials = this.cipher.decrypt(
      connection.id,
      connection.credentials,
    );
    if (!provider.verifyWebhook(input.rawBody, input.headers, credentials)) {
      await this.events.markRejected(eventId, 'Invalid signature', false);
      // Logged without the body, the signature or any secret.
      this.logger.warn(
        { eventId, provider: provider.name, connectionId: connection.id },
        'Rejected a webhook with an invalid signature',
      );
      throw new DomainError(
        'INVALID_WEBHOOK_SIGNATURE',
        'The webhook signature is not valid',
      );
    }

    let event;
    try {
      event = provider.parseWebhook(input.body);
    } catch (error) {
      const reason =
        error instanceof ProviderRequestError
          ? error.message
          : 'Unreadable payload';
      await this.events.markRejected(eventId, reason, true);
      throw new DomainError('INVALID_WEBHOOK_PAYLOAD', reason);
    }

    if (await this.events.isAlreadyHandled(event.dedupeKey)) {
      await this.events.markHandled(eventId, {
        status: 'IGNORED',
        dedupeKey: null,
        eventType: event.eventType,
        note: 'Duplicate delivery',
      });
      return 'duplicate';
    }

    const payment = event.orderReference
      ? await this.payments.findByProviderReference(event.orderReference)
      : null;
    const attempt = payment?.attempts.find(
      (candidate) => candidate.providerReference === event.orderReference,
    );
    if (!payment || !attempt || attempt.gatewayConnectionId !== connection.id) {
      return this.ignore(
        eventId,
        event.dedupeKey,
        event.eventType,
        'No matching attempt for this connection',
      );
    }
    if (event.kind !== 'payment') {
      return this.ignore(
        eventId,
        event.dedupeKey,
        event.eventType,
        'Not a payment event (refund results come from the refund API answer)',
        payment.id,
        attempt.id,
      );
    }

    try {
      await this.sync.syncAttempt(attempt.id, event.paymentTransactionRef);
    } catch (error) {
      if (!(error instanceof ProviderRequestError)) throw error;
      await this.events.markFailed(eventId, {
        eventType: event.eventType,
        error: error.message,
        paymentId: payment.id,
        attemptId: attempt.id,
      });
      // Not acknowledged: the gateway retries the webhook later; reconciliation also catches up.
      throw new DomainError(
        'WEBHOOK_CONFIRMATION_FAILED',
        'Could not confirm the payment status with the gateway. Please retry.',
      );
    }

    const marked = await this.events.markHandled(eventId, {
      status: 'PROCESSED',
      dedupeKey: event.dedupeKey,
      eventType: event.eventType,
      paymentId: payment.id,
      attemptId: attempt.id,
    });
    return marked === 'duplicate' ? 'duplicate' : 'processed';
  }

  private async findConnection(
    input: IncomingWebhook,
    adapter: PaymentProviderPort | undefined,
  ): Promise<GatewayConnectionRecord | null> {
    if (input.connectionId !== undefined) {
      return UUID.test(input.connectionId)
        ? this.connections.findById(input.connectionId)
        : null;
    }
    if (adapter?.capabilities().webhook.routing !== 'per-account-url') {
      return null;
    }
    const reference = adapter.peekOrderReference?.(input.body);
    const payment = reference
      ? await this.payments.findByProviderReference(reference)
      : null;
    const attempt = payment?.attempts.find(
      (candidate) => candidate.providerReference === reference,
    );
    return attempt
      ? this.connections.findById(attempt.gatewayConnectionId)
      : null;
  }

  private async ignore(
    eventId: string,
    dedupeKey: string,
    eventType: string,
    note: string,
    paymentId?: string,
    attemptId?: string,
  ): Promise<WebhookResult> {
    const marked = await this.events.markHandled(eventId, {
      status: 'IGNORED',
      dedupeKey,
      eventType,
      note,
      paymentId,
      attemptId,
    });
    return marked === 'duplicate' ? 'duplicate' : 'ignored';
  }
}
