import { Injectable } from '@nestjs/common';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import type { Payment } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import type { Refund } from '../../domain/refund.js';
import { loadPaymentForClient } from '../payment-lookup.js';

/** One refund of one of the client app's payments (REFUND_NOT_FOUND for any other id). */
@Injectable()
export class GetRefundUseCase {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(
    clientApp: AuthenticatedClientApp,
    paymentId: string,
    refundId: string,
  ): Promise<{ payment: Payment; refund: Refund }> {
    const payment = await loadPaymentForClient(
      this.payments,
      clientApp,
      paymentId,
    );
    return { payment, refund: payment.findRefund(refundId) };
  }
}
