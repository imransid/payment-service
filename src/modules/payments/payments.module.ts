import { Module } from '@nestjs/common';
import { PaymentRepository } from './domain/payment.repository.js';
import { PrismaPaymentRepository } from './infrastructure/prisma-payment.repository.js';

@Module({
  providers: [
    { provide: PaymentRepository, useClass: PrismaPaymentRepository },
  ],
  exports: [PaymentRepository],
})
export class PaymentsModule {}
