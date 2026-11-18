import type { Payment } from '../domain/payment.js';
import type { PaymentAttempt } from '../domain/payment-attempt.js';
import type { Refund } from '../domain/refund.js';
import type { AdminPaymentDto } from './admin-payment.dto.js';
import type {
  CreatePaymentResponseDto,
  PaymentAttemptDto,
  PaymentDto,
  PaymentRefundDto,
} from './payment.dto.js';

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
    pendingReason: payment.pendingAttempt?.pendingReason ?? null,
    attempts: payment.attempts.map(toAttemptDto),
    refunds: payment.refunds.map(toRefundDto),
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

export function toAttemptDto(attempt: PaymentAttempt): PaymentAttemptDto {
  return {
    id: attempt.id,
    provider: attempt.provider,
    status: attempt.status,
    checkoutUrl: attempt.checkoutUrl,
    expiresAt: attempt.expiresAt,
    failureCode: attempt.failureCode,
    failureMessage: attempt.failureMessage,
    createdAt: attempt.createdAt,
  };
}

export function toRefundDto(refund: Refund): PaymentRefundDto {
  return {
    id: refund.id,
    amount: refund.amount.amountMinor,
    currency: refund.amount.currency.code,
    status: refund.status,
    reason: refund.reason,
    isExternal: refund.isExternal,
    failureMessage: refund.failureMessage,
    createdAt: refund.createdAt,
  };
}

/** Admins also see the client app and the gateway references, to look the payment up at the gateway. */
export function toAdminPaymentDto(payment: Payment): AdminPaymentDto {
  return Object.assign(toPaymentDto(payment), {
    clientAppId: payment.clientAppId,
    attempts: payment.attempts.map((attempt) =>
      Object.assign(toAttemptDto(attempt), {
        gatewayConnectionId: attempt.gatewayConnectionId,
        providerReference: attempt.providerReference,
        providerSessionId: attempt.providerSessionId,
        providerOrderId: attempt.providerOrderId,
        providerTransactionId: attempt.providerTransactionId,
      }),
    ),
    refunds: payment.refunds.map((refund) =>
      Object.assign(toRefundDto(refund), {
        providerRefundId: refund.providerRefundId,
        failureCode: refund.failureCode,
      }),
    ),
  });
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
