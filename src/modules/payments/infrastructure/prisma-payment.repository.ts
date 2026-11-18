import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  Payment as PaymentRow,
  PaymentAttempt as AttemptRow,
  Prisma,
  Refund as RefundRow,
} from '../../../generated/prisma/client.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { Money } from '../../../shared/domain/money.js';
import { isUniqueViolation } from '../../../shared/infrastructure/prisma/prisma-errors.js';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import { Payment } from '../domain/payment.js';
import { PaymentAttempt } from '../domain/payment-attempt.js';
import { webhookEventName } from '../domain/payment-events.js';
import {
  PaymentRepository,
  type PaymentSearchFilter,
} from '../domain/payment.repository.js';
import { Refund } from '../domain/refund.js';
import { redactProviderResponse } from './redact-provider-response.js';

const INCLUDE = {
  attempts: { orderBy: { createdAt: 'asc' } },
  refunds: { orderBy: { createdAt: 'asc' } },
} as const;

type PaymentWithChildren = PaymentRow & {
  attempts: AttemptRow[];
  refunds: RefundRow[];
};

@Injectable()
export class PrismaPaymentRepository extends PaymentRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  private get db() {
    return this.transactions.db;
  }

  add(payment: Payment): Promise<void> {
    return this.transactions.run(async () => {
      const props = payment.toProps();
      try {
        await this.db.payment.create({
          data: {
            ...paymentColumns(payment),
            clientAppId: props.clientAppId,
            mode: props.mode === 'live' ? 'LIVE' : 'TEST',
            externalOrderId: props.externalOrderId,
            amountMinor: BigInt(props.amount.amountMinor),
            currency: props.amount.currency.code,
            customerEmail: props.customer.email,
            customerReference: props.customer.reference,
            customerName: props.customer.name,
            customerPhone: props.customer.phone,
            payeeReference: props.payee?.reference ?? null,
            payeeProviderAccountRef: props.payee?.providerAccountRef ?? null,
            metadata: (props.metadata ?? undefined) as
              Prisma.InputJsonValue | undefined,
            returnUrl: props.returnUrl,
            language: props.language,
            description: props.description,
            id: props.id,
            version: props.version,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new DomainError(
            'DUPLICATE_EXTERNAL_ORDER_ID',
            `This client app already has a payment for order "${props.externalOrderId}"`,
          );
        }
        throw error;
      }
      await this.saveChildren(payment);
      await this.writeOutbox(payment);
    });
  }

  save(payment: Payment): Promise<void> {
    return this.transactions.run(async () => {
      // Optimistic locking: only update the row if nobody changed it since we loaded it.
      const result = await this.db.payment.updateMany({
        where: { id: payment.id, version: payment.version },
        data: { ...paymentColumns(payment), version: { increment: 1 } },
      });
      if (result.count === 0) {
        throw new DomainError(
          'CONCURRENT_MODIFICATION',
          'The payment was changed by someone else at the same time. Try again.',
        );
      }
      await this.saveChildren(payment);
      await this.writeOutbox(payment);
      payment.markSaved();
    });
  }

  async findById(id: string): Promise<Payment | null> {
    return toPayment(
      await this.db.payment.findUnique({ where: { id }, include: INCLUDE }),
    );
  }

  async findForClientApp(
    clientAppId: string,
    id: string,
  ): Promise<Payment | null> {
    return toPayment(
      await this.db.payment.findFirst({
        where: { id, clientAppId },
        include: INCLUDE,
      }),
    );
  }

  async findByExternalOrderId(
    clientAppId: string,
    externalOrderId: string,
  ): Promise<Payment | null> {
    return toPayment(
      await this.db.payment.findUnique({
        where: {
          clientAppId_externalOrderId: { clientAppId, externalOrderId },
        },
        include: INCLUDE,
      }),
    );
  }

  async findByAttemptId(attemptId: string): Promise<Payment | null> {
    return toPayment(
      await this.db.payment.findFirst({
        where: { attempts: { some: { id: attemptId } } },
        include: INCLUDE,
      }),
    );
  }

  async findByProviderReference(
    providerReference: string,
  ): Promise<Payment | null> {
    return toPayment(
      await this.db.payment.findFirst({
        where: { attempts: { some: { providerReference } } },
        include: INCLUDE,
      }),
    );
  }

  async search(
    filter: PaymentSearchFilter,
  ): Promise<{ items: Payment[]; total: number }> {
    const where: Prisma.PaymentWhereInput = {
      clientAppId: filter.clientAppId,
      status: filter.status,
      externalOrderId: filter.externalOrderId,
    };
    if (filter.mode) where.mode = filter.mode === 'live' ? 'LIVE' : 'TEST';
    if (filter.hasPendingRefund) {
      where.refunds = { some: { status: 'PENDING' } };
    }
    const [rows, total] = await Promise.all([
      this.db.payment.findMany({
        where,
        include: INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: filter.limit,
        skip: filter.offset,
      }),
      this.db.payment.count({ where }),
    ]);
    return {
      items: rows.map((row) => toPayment(row) as Payment),
      total,
    };
  }

  async recordProviderResponse(
    attemptId: string,
    raw: Record<string, unknown>,
  ): Promise<void> {
    await this.db.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        rawLastResponse: redactProviderResponse(raw) as Prisma.InputJsonValue,
      },
    });
  }

  private async saveChildren(payment: Payment): Promise<void> {
    for (const attempt of payment.attempts) {
      const data = attemptColumns(attempt);
      await this.db.paymentAttempt.upsert({
        where: { id: attempt.id },
        create: {
          ...data,
          id: attempt.id,
          paymentId: payment.id,
          gatewayConnectionId: attempt.gatewayConnectionId,
          provider: attempt.provider,
          providerReference: attempt.providerReference,
          expiresAt: attempt.expiresAt,
          createdAt: attempt.createdAt,
        },
        update: data,
      });
    }
    for (const refund of payment.refunds) {
      const data = refundColumns(refund);
      await this.db.refund.upsert({
        where: { id: refund.id },
        create: {
          ...data,
          id: refund.id,
          paymentId: payment.id,
          attemptId: refund.attemptId,
          amountMinor: BigInt(refund.amount.amountMinor),
          currency: refund.amount.currency.code,
          reason: refund.reason,
          isExternal: refund.isExternal,
          createdAt: refund.createdAt,
        },
        update: data,
      });
    }
  }

  /** Domain events become outbox rows in the same transaction (transactional outbox). */
  private async writeOutbox(payment: Payment): Promise<void> {
    const events = payment.pullEvents();
    if (events.length === 0) return;
    await this.db.outboxEvent.createMany({
      data: events.map((event) => ({
        id: randomUUID(),
        clientAppId: event.clientAppId,
        aggregateType: 'payment',
        aggregateId: event.paymentId,
        eventType: webhookEventName(event.type),
        payload: event.data as Prisma.InputJsonValue,
        createdAt: event.occurredAt,
        nextAttemptAt: event.occurredAt,
      })),
    });
  }
}

/** Columns that can change after creation. */
function paymentColumns(payment: Payment) {
  return {
    status: payment.status,
    reviewReason: payment.reviewReason,
    updatedAt: payment.updatedAt,
  };
}

function attemptColumns(attempt: PaymentAttempt) {
  return {
    providerSessionId: attempt.providerSessionId,
    providerOrderId: attempt.providerOrderId,
    providerTransactionId: attempt.providerTransactionId,
    checkoutUrl: attempt.checkoutUrl,
    status: attempt.status,
    pendingReason: attempt.pendingReason,
    failureCode: attempt.failureCode,
    failureMessage: attempt.failureMessage,
    paidAmountMinor: attempt.paidAmount
      ? BigInt(attempt.paidAmount.amountMinor)
      : null,
    paidCurrency: attempt.paidAmount?.currency.code ?? null,
  };
}

function refundColumns(refund: Refund) {
  return {
    status: refund.status,
    providerRefundId: refund.providerRefundId,
    failureCode: refund.failureCode,
    failureMessage: refund.failureMessage,
  };
}

function toMinor(value: bigint): number {
  const minor = Number(value);
  if (!Number.isSafeInteger(minor)) {
    throw new Error('Stored amount is too large for a safe integer');
  }
  return minor;
}

function toPayment(row: PaymentWithChildren | null): Payment | null {
  if (!row) return null;
  const amount = Money.ofMinor(toMinor(row.amountMinor), row.currency);
  return Payment.restore({
    id: row.id,
    clientAppId: row.clientAppId,
    mode: row.mode === 'LIVE' ? 'live' : 'test',
    externalOrderId: row.externalOrderId,
    amount,
    status: row.status,
    description: row.description,
    customer: {
      email: row.customerEmail,
      reference: row.customerReference,
      name: row.customerName,
      phone: row.customerPhone,
    },
    payee: row.payeeReference
      ? {
          reference: row.payeeReference,
          providerAccountRef: row.payeeProviderAccountRef,
        }
      : null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? null,
    returnUrl: row.returnUrl,
    language: row.language === 'ar' ? 'ar' : 'en',
    reviewReason: row.reviewReason,
    version: row.version,
    attempts: row.attempts.map((attempt) =>
      PaymentAttempt.restore({
        id: attempt.id,
        gatewayConnectionId: attempt.gatewayConnectionId,
        provider: attempt.provider,
        providerReference: attempt.providerReference,
        providerSessionId: attempt.providerSessionId,
        providerOrderId: attempt.providerOrderId,
        providerTransactionId: attempt.providerTransactionId,
        checkoutUrl: attempt.checkoutUrl,
        status: attempt.status,
        pendingReason: attempt.pendingReason,
        failureCode: attempt.failureCode,
        failureMessage: attempt.failureMessage,
        paidAmount:
          attempt.paidAmountMinor !== null && attempt.paidCurrency
            ? Money.ofMinor(
                toMinor(attempt.paidAmountMinor),
                attempt.paidCurrency,
              )
            : null,
        expiresAt: attempt.expiresAt,
        createdAt: attempt.createdAt,
      }),
    ),
    refunds: row.refunds.map((refund) =>
      Refund.restore({
        id: refund.id,
        attemptId: refund.attemptId,
        amount: Money.ofMinor(toMinor(refund.amountMinor), refund.currency),
        reason: refund.reason,
        status: refund.status,
        providerRefundId: refund.providerRefundId,
        failureCode: refund.failureCode,
        failureMessage: refund.failureMessage,
        isExternal: refund.isExternal,
        createdAt: refund.createdAt,
      }),
    ),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
