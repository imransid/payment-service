import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { CredentialsCipher } from '../../gateways/application/credentials-cipher.js';
import type { GatewayConnectionRecord } from '../../gateways/application/gateway-connection.repository.js';
import { ProviderRegistry } from '../../gateways/application/provider-registry.js';
import { ProviderRequestError } from '../../gateways/application/provider-request.error.js';
import { providerWebhookUrl } from '../../gateways/application/webhook-url.js';
import type { Payment } from '../domain/payment.js';
import { PaymentRepository } from '../domain/payment.repository.js';

/**
 * Starts a checkout for a payment: tries the selected gateway connections in order.
 * - Success: the attempt is started and the payment becomes PENDING.
 * - Retryable failure (timeout, 5xx): the attempt is recorded as failed and the next connection
 *   (a fallback) is tried. Both attempts stay on the payment, as the spec asks.
 * - Non-retryable failure (bad credentials, rejected input): recorded, no fallback.
 * The gateway calls happen outside any database transaction, so a slow gateway never holds locks.
 * Throws DomainError PROVIDER_UNAVAILABLE (502) after saving the failed attempts if nothing worked.
 */
@Injectable()
export class CheckoutStarter {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async start(
    payment: Payment,
    candidates: readonly GatewayConnectionRecord[],
  ): Promise<void> {
    let lastError = 'No gateway connection was tried';
    const responses: Array<{
      attemptId: string;
      raw: Record<string, unknown>;
    }> = [];

    for (const connection of candidates) {
      const provider = this.registry.get(connection.provider);
      const attemptId = randomUUID();
      const now = this.clock.now();
      const expiresAt = new Date(
        now.getTime() + this.config.checkoutTtlMinutes * 60_000,
      );
      try {
        const checkout = await provider.createCheckout(
          {
            mode: payment.mode,
            // The attempt id is our order reference at the gateway: unique per attempt.
            orderReference: attemptId,
            amount: payment.amount,
            description: payment.description ?? undefined,
            customer: {
              email: payment.customer.email,
              reference: payment.customer.reference,
              name: payment.customer.name ?? undefined,
              phone: payment.customer.phone ?? undefined,
            },
            language: payment.language,
            returnUrl: `${this.config.publicBaseUrl}/v1/checkout/return/${attemptId}`,
            webhookUrl: providerWebhookUrl(
              this.config.publicBaseUrl,
              connection,
              provider.capabilities().webhook.routing,
            ),
            expiresAt,
            connectedAccountRef: payment.payee?.providerAccountRef ?? undefined,
          },
          // Decrypted only for this call.
          this.cipher.decrypt(connection.id, connection.credentials),
        );
        payment.startAttempt(
          {
            id: attemptId,
            gatewayConnectionId: connection.id,
            provider: connection.provider,
            providerReference: attemptId,
            providerSessionId: checkout.sessionId,
            checkoutUrl: checkout.checkoutUrl,
            expiresAt: checkout.expiresAt,
          },
          now,
        );
        responses.push({ attemptId, raw: checkout.raw });
        break;
      } catch (error) {
        if (!(error instanceof ProviderRequestError)) throw error;
        lastError = error.message;
        payment.recordFailedCheckout(
          {
            id: attemptId,
            gatewayConnectionId: connection.id,
            provider: connection.provider,
            providerReference: attemptId,
            failureCode: error.retryable
              ? 'PROVIDER_UNAVAILABLE'
              : 'PROVIDER_REJECTED',
            failureMessage: error.message,
            expiresAt,
          },
          now,
        );
        if (!error.retryable) break;
      }
    }

    await this.payments.save(payment);
    for (const { attemptId, raw } of responses) {
      await this.payments.recordProviderResponse(attemptId, raw);
    }

    if (payment.status !== 'PENDING') {
      throw new DomainError(
        'PROVIDER_UNAVAILABLE',
        `The payment was saved, but no gateway could create a checkout. Try POST /v1/payments/${payment.id}/retry later. Last error: ${lastError}`,
        { paymentId: payment.id },
      );
    }
  }
}
