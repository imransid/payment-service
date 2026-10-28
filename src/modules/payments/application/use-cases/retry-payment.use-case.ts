import { Injectable } from '@nestjs/common';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { GatewaySelector } from '../../../gateways/application/gateway-selector.js';
import type { Payment } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import { CheckoutStarter } from '../checkout-starter.js';
import { loadPaymentForClient } from '../payment-lookup.js';

/**
 * A new checkout for a payment that is FAILED, EXPIRED, or still CREATED because no gateway
 * could start one. The client app may switch provider. The payment id stays the same.
 */
@Injectable()
export class RetryPaymentUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly selector: GatewaySelector,
    private readonly checkout: CheckoutStarter,
  ) {}

  async execute(
    clientApp: AuthenticatedClientApp,
    paymentId: string,
    input: { provider?: string },
  ): Promise<Payment> {
    const payment = await loadPaymentForClient(
      this.payments,
      clientApp,
      paymentId,
    );
    if (!payment.canStartAttempt) {
      throw new DomainError(
        'PAYMENT_NOT_RETRYABLE',
        `A ${payment.status} payment cannot get a new checkout${payment.pendingAttempt ? ' (one is still in progress)' : ''}`,
      );
    }
    const candidates = await this.selector.select({
      clientAppId: clientApp.id,
      mode: payment.mode,
      currency: payment.amount.currency.code,
      requestedProvider: input.provider,
      needsConnectedAccount: Boolean(payment.payee?.providerAccountRef),
    });
    await this.checkout.start(payment, candidates);
    return payment;
  }
}
