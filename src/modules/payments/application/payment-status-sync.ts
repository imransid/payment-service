import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { CredentialsCipher } from '../../gateways/application/credentials-cipher.js';
import { GatewayConnectionRepository } from '../../gateways/application/gateway-connection.repository.js';
import type { ProviderPaymentStatus } from '../../gateways/application/payment-provider.port.js';
import { ProviderRegistry } from '../../gateways/application/provider-registry.js';
import type { AttemptOutcome, Payment } from '../domain/payment.js';
import { PaymentRepository } from '../domain/payment.repository.js';
import { retryOnConcurrentModification } from './payment-lookup.js';

/**
 * The one way payment status changes from gateway news. Used by the checkout return page,
 * inbound webhooks (after their signature check) and the reconciliation job.
 * syncAttempt() asks the gateway for the real status: the browser redirect alone is never trusted.
 */
@Injectable()
export class PaymentStatusSync {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly connections: GatewayConnectionRepository,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Reads the attempt's status from its gateway and applies it. Gateway errors are thrown.
   * verifiedTransactionRef: the paying transaction's id from a VERIFIED webhook, for gateways
   * whose status answer does not carry it (Telr). Refunds need it.
   */
  async syncAttempt(
    attemptId: string,
    verifiedTransactionRef?: string,
  ): Promise<Payment> {
    const payment = await this.load(attemptId);
    const attempt = payment.findAttempt(attemptId);
    if (!attempt.providerSessionId) return payment; // never reached the gateway

    const connection = await this.connections.findById(
      attempt.gatewayConnectionId,
    );
    if (!connection) {
      throw new DomainError(
        'GATEWAY_CONNECTION_NOT_FOUND',
        'The gateway connection of this attempt no longer exists',
      );
    }
    const status = await this.registry.get(attempt.provider).getPaymentStatus(
      {
        mode: payment.mode,
        sessionId: attempt.providerSessionId,
        orderReference: attempt.providerReference,
        currency: payment.amount.currency.code,
      },
      this.cipher.decrypt(connection.id, connection.credentials),
    );
    await this.payments.recordProviderResponse(attemptId, status.raw);
    const outcome = toOutcome(status);
    outcome.providerTransactionId ??= verifiedTransactionRef;
    return this.applyOutcome(attemptId, outcome);
  }

  /** Applies an outcome to an attempt, reloading and retrying if another worker saved first. */
  applyOutcome(attemptId: string, outcome: AttemptOutcome): Promise<Payment> {
    return retryOnConcurrentModification(async () => {
      const payment = await this.load(attemptId);
      payment.applyAttemptOutcome(attemptId, outcome, this.clock.now());
      await this.payments.save(payment);
      return payment;
    });
  }

  private async load(attemptId: string): Promise<Payment> {
    const payment = await this.payments.findByAttemptId(attemptId);
    if (!payment) {
      throw new DomainError(
        'ATTEMPT_NOT_FOUND',
        'No payment attempt with this id',
      );
    }
    return payment;
  }
}

export function toOutcome(status: ProviderPaymentStatus): AttemptOutcome {
  return {
    status: status.status,
    paidAmount: status.paidAmount,
    providerOrderId: status.providerOrderId,
    providerTransactionId: status.providerTransactionId,
    failureCode:
      status.status === 'FAILED' || status.status === 'CANCELLED'
        ? `PROVIDER_${status.providerStatus}`
        : undefined,
  };
}
