import { Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import type { Payment } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import {
  loadPaymentForClient,
  retryOnConcurrentModification,
} from '../payment-lookup.js';

/**
 * Cancels a CREATED or PENDING payment. If the customer still pays the open checkout,
 * the payment goes to REQUIRES_REVIEW (money may have moved), never silently ignored.
 */
@Injectable()
export class CancelPaymentUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    clientApp: AuthenticatedClientApp,
    paymentId: string,
  ): Promise<Payment> {
    return retryOnConcurrentModification(async () => {
      const payment = await loadPaymentForClient(
        this.payments,
        clientApp,
        paymentId,
      );
      payment.cancel(this.clock.now());
      await this.payments.save(payment);
      return payment;
    });
  }
}
