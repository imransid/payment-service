import type { Payment } from '../domain/payment.js';
import type { CreatePaymentResponseDto, PaymentDto } from './payment.dto.js';

// Field by field on purpose: gateway raw responses, credentials and internal ids never reach a client.

export function toPaymentDto(payment: Payment): PaymentDto {
  const open = payment.pendingAttempt;
  return {
    id: payment.id,
    externalOrderId: payment.externalOrderId,
    status: payment.status,
    amount: payment.amount.amountMinor,
    currency: payment.amount.currency.code,
    mode: payment.mode,
    checkoutUrl: open?.checkoutUrl ?? null,
    expiresAt: open?.expiresAt ?? null,
    description: payment.description,
    customer: {
      email: payment.customer.email,
      reference: payment.customer.reference,
      name: payment.customer.name,
      phone: payment.customer.phone,
    },
    payee: payment.payee
      ? {
          reference: payment.payee.reference,
          providerAccountRef: payment.payee.providerAccountRef,
        }
      : null,
    metadata: payment.metadata,
    returnUrl: payment.returnUrl,
    language: payment.language,
    refundedAmount: payment.refundedAmount.amountMinor,
    refundableAmount: payment.refundableAmount.amountMinor,
    reviewReason: payment.reviewReason,
    attempts: payment.attempts.map((attempt) => ({
      id: attempt.id,
      provider: attempt.provider,
      status: attempt.status,
      checkoutUrl: attempt.checkoutUrl,
      expiresAt: attempt.expiresAt,
      failureCode: attempt.failureCode,
      failureMessage: attempt.failureMessage,
      createdAt: attempt.createdAt,
    })),
    refunds: payment.refunds.map((refund) => ({
      id: refund.id,
      amount: refund.amount.amountMinor,
      currency: refund.amount.currency.code,
      status: refund.status,
      reason: refund.reason,
      isExternal: refund.isExternal,
      failureMessage: refund.failureMessage,
      createdAt: refund.createdAt,
    })),
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

export function toCreatePaymentResponse(
  payment: Payment,
): CreatePaymentResponseDto {
  const dto = toPaymentDto(payment);
  return {
    paymentId: dto.id,
    status: dto.status,
    checkoutUrl: dto.checkoutUrl,
    expiresAt: dto.expiresAt,
    payment: dto,
  };
}
