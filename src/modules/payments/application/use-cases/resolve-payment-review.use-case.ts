import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AuditContext } from '../../../../shared/application/audit-context.js';
import { UnitOfWork } from '../../../../shared/application/unit-of-work.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { AuditTrail } from '../../../audit/application/audit-trail.js';
import type { Payment, ReviewResolution } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import {
  loadPaymentForAdmin,
  retryOnConcurrentModification,
} from '../payment-lookup.js';

/**
 * Admin action: decide what happened to a payment in REQUIRES_REVIEW (SUCCEEDED, CANCELLED, or
 * REFUNDED for a refund already made at the gateway). The note and the change are audit logged
 * in the same transaction, and the client app gets the event for the new status.
 */
@Injectable()
export class ResolvePaymentReviewUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly auditTrail: AuditTrail,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(
    paymentId: string,
    input: {
      target: ReviewResolution;
      note: string;
      gatewayRefundReference?: string;
    },
    context: AuditContext,
  ): Promise<Payment> {
    return retryOnConcurrentModification(() =>
      this.unitOfWork.run(async () => {
        const payment = await loadPaymentForAdmin(this.payments, paymentId);
        const before = {
          status: payment.status,
          reviewReason: payment.reviewReason,
        };
        payment.resolveReview(
          {
            target: input.target,
            note: input.note,
            gatewayRefundReference: input.gatewayRefundReference,
            refundId: randomUUID(),
          },
          this.clock.now(),
        );
        await this.payments.save(payment);
        await this.auditTrail.record({
          ...context,
          action: 'payment.review_resolved',
          entityType: 'payment',
          entityId: payment.id,
          before,
          after: {
            status: payment.status,
            note: input.note,
            gatewayRefundReference: input.gatewayRefundReference ?? null,
          },
        });
        return payment;
      }),
    );
  }
}
