import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import type { Payment } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import {
  loadPaymentForAdmin,
  retryOnConcurrentModification,
} from '../payment-lookup.js';

/**
 * Admin action: settle a refund stuck in PENDING (the gateway said "pending" or never answered),
 * after checking the gateway dashboard. Audit logged; the client app gets payment.refunded or
 * payment.refund_failed.
 */
@Injectable()
export class ResolvePendingRefundUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly auditTrail: AuditTrail,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    paymentId: string,
    refundId: string,
    input: {
      outcome: 'SUCCEEDED' | 'FAILED';
      note: string;
      gatewayRefundReference?: string;
    },
    context: AuditContext,
  ): Promise<Payment> {
    return retryOnConcurrentModification(() =>
      this.unitOfWork.run(async () => {
        const payment = await loadPaymentForAdmin(this.payments, paymentId);
        payment.resolvePendingRefund(refundId, input, this.clock.now());
        await this.payments.save(payment);
        const refund = payment.findRefund(refundId);
        await this.auditTrail.record({
          ...context,
          action: 'refund.resolved',
          entityType: 'refund',
          entityId: refundId,
          before: { status: 'PENDING' },
          after: {
            status: refund.status,
            paymentId: payment.id,
            note: input.note,
            providerRefundId: refund.providerRefundId,
          },
        });
        return payment;
      }),
    );
  }
}
