import { Module } from '@nestjs/common';
import { ClientAppsModule } from '../client-apps/client-apps.module.js';
import { GatewaysModule } from '../gateways/gateways.module.js';
import { CheckoutStarter } from './application/checkout-starter.js';
import { PaymentStatusSync } from './application/payment-status-sync.js';
import { CancelPaymentUseCase } from './application/use-cases/cancel-payment.use-case.js';
import { CreatePaymentUseCase } from './application/use-cases/create-payment.use-case.js';
import { CreateRefundUseCase } from './application/use-cases/create-refund.use-case.js';
import { GetPaymentUseCase } from './application/use-cases/get-payment.use-case.js';
import { GetRefundUseCase } from './application/use-cases/get-refund.use-case.js';
import { ResolvePaymentReviewUseCase } from './application/use-cases/resolve-payment-review.use-case.js';
import { ResolvePendingRefundUseCase } from './application/use-cases/resolve-pending-refund.use-case.js';
import { RetryPaymentUseCase } from './application/use-cases/retry-payment.use-case.js';
import { PaymentRepository } from './domain/payment.repository.js';
import { PrismaPaymentRepository } from './infrastructure/prisma-payment.repository.js';
import { AdminPaymentsController } from './interface/admin-payments.controller.js';
import { CheckoutReturnController } from './interface/checkout-return.controller.js';
import { PaymentsController } from './interface/payments.controller.js';
import { RefundsController } from './interface/refunds.controller.js';

@Module({
  imports: [ClientAppsModule, GatewaysModule],
  controllers: [
    PaymentsController,
    RefundsController,
    CheckoutReturnController,
    AdminPaymentsController,
  ],
  providers: [
    { provide: PaymentRepository, useClass: PrismaPaymentRepository },
    CheckoutStarter,
    PaymentStatusSync,
    CreatePaymentUseCase,
    RetryPaymentUseCase,
    CancelPaymentUseCase,
    GetPaymentUseCase,
    CreateRefundUseCase,
    GetRefundUseCase,
    ResolvePaymentReviewUseCase,
    ResolvePendingRefundUseCase,
  ],
  // Webhooks (Phase 8) and reconciliation (Phase 11) apply gateway news through PaymentStatusSync.
  exports: [PaymentRepository, PaymentStatusSync],
})
export class PaymentsModule {}
