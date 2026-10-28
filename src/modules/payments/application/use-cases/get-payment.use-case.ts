import { Injectable } from '@nestjs/common';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import type { Payment } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import { loadPaymentForClient } from '../payment-lookup.js';

/** Read side for client apps: always scoped to the authenticated app and its key mode. */
@Injectable()
export class GetPaymentUseCase {
  constructor(private readonly payments: PaymentRepository) {}

  byId(clientApp: AuthenticatedClientApp, paymentId: string): Promise<Payment> {
    return loadPaymentForClient(this.payments, clientApp, paymentId);
  }

  async byExternalOrderId(
    clientApp: AuthenticatedClientApp,
    externalOrderId: string,
  ): Promise<Payment> {
    const payment = await this.payments.findByExternalOrderId(
      clientApp.id,
      externalOrderId,
    );
    if (!payment || payment.mode !== clientApp.mode) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'No payment for this order');
    }
    return payment;
  }
}
