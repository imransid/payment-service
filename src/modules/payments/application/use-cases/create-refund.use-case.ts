import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { Money } from '../../../../shared/domain/money.js';
import { CredentialsCipher } from '../../../gateways/application/credentials-cipher.js';
import { GatewayConnectionRepository } from '../../../gateways/application/gateway-connection.repository.js';
import type {
  DecryptedCredentials,
  PaymentProviderPort,
  ProviderRefundResult,
} from '../../../gateways/application/payment-provider.port.js';
import { ProviderRegistry } from '../../../gateways/application/provider-registry.js';
import { ProviderRequestError } from '../../../gateways/application/provider-request.error.js';
import type { Payment } from '../../domain/payment.js';
import type { PaymentAttempt } from '../../domain/payment-attempt.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import type { Refund } from '../../domain/refund.js';
import {
  loadPaymentForClient,
  retryOnConcurrentModification,
} from '../payment-lookup.js';
import { assertRefundSupported } from '../refund-policy.js';

interface Reservation {
  payment: Payment;
  refund: Refund;
  attempt: PaymentAttempt;
  provider: PaymentProviderPort;
  credentials: DecryptedCredentials;
}

/**
 * Refunds all or part of a succeeded payment, in three steps:
 * 1. Reserve: the refund is saved as PENDING first (optimistic locking), so two refunds at the
 *    same time can never add up to more than was paid.
 * 2. Ask the gateway (outside any transaction).
 * 3. Settle: SUCCEEDED or FAILED from the gateway's answer. When the gateway says "pending", or
 *    gives no answer (timeout, 5xx: the money may or may not have moved), the refund stays
 *    PENDING and keeps its amount reserved until an admin settles it.
 */
@Injectable()
export class CreateRefundUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly connections: GatewayConnectionRepository,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CreateRefundUseCase.name);
  }

  async execute(
    clientApp: AuthenticatedClientApp,
    paymentId: string,
    input: { amount?: number; reason?: string },
  ): Promise<{ payment: Payment; refund: Refund }> {
    const reservation = await this.reserve(clientApp, paymentId, input);
    const result = await this.askGateway(reservation);
    const payment = result
      ? await this.settle(paymentId, reservation.refund.id, result)
      : await this.reload(paymentId);
    return { payment, refund: payment.findRefund(reservation.refund.id) };
  }

  private reserve(
    clientApp: AuthenticatedClientApp,
    paymentId: string,
    input: { amount?: number; reason?: string },
  ): Promise<Reservation> {
    const refundId = randomUUID();
    return retryOnConcurrentModification(async () => {
      const payment = await loadPaymentForClient(
        this.payments,
        clientApp,
        paymentId,
      );
      const isRefundable =
        payment.status === 'SUCCEEDED' ||
        payment.status === 'PARTIALLY_REFUNDED';
      if (
        input.amount === undefined &&
        isRefundable &&
        payment.refundableAmount.isZero()
      ) {
        throw new DomainError(
          'REFUND_EXCEEDS_REFUNDABLE',
          'Nothing is left to refund (other refunds may still be in progress)',
          { refundableMinor: 0 },
        );
      }
      const amount =
        input.amount === undefined
          ? payment.refundableAmount
          : Money.ofMinor(input.amount, payment.amount.currency);

      // Domain rules first (status, currency, amount), then what the gateway can do.
      const refund = payment.requestRefund(
        { id: refundId, amount, reason: input.reason ?? null },
        this.clock.now(),
      );
      const attempt = payment.findAttempt(refund.attemptId ?? '');
      const provider = this.registry.get(attempt.provider);
      assertRefundSupported(
        provider.capabilities(),
        provider.name,
        !amount.equals(payment.amount),
      );
      const connection = await this.connections.findById(
        attempt.gatewayConnectionId,
      );
      if (!connection) {
        throw new DomainError(
          'GATEWAY_CONNECTION_NOT_FOUND',
          'The gateway connection of this payment no longer exists',
        );
      }
      const credentials = this.cipher.decrypt(
        connection.id,
        connection.credentials,
      );

      await this.payments.save(payment);
      return { payment, refund, attempt, provider, credentials };
    });
  }

  /** The gateway's answer, or null when the outcome is unknown. */
  private async askGateway(
    reservation: Reservation,
  ): Promise<ProviderRefundResult | null> {
    const { payment, refund, attempt, provider, credentials } = reservation;
    try {
      return await provider.refund(
        {
          mode: payment.mode,
          refundId: refund.id,
          providerOrderId:
            attempt.providerOrderId ??
            (await this.lookUpProviderOrderId(reservation)),
          providerTransactionId: attempt.providerTransactionId,
          amount: refund.amount,
          reason: refund.reason ?? undefined,
        },
        credentials,
      );
    } catch (error) {
      if (error instanceof ProviderRequestError && !error.retryable) {
        // The gateway was never asked, or refused: no money moved.
        return {
          status: 'FAILED',
          failureCode: 'PROVIDER_ERROR',
          failureMessage: error.message,
          raw: {},
        };
      }
      this.logger.warn(
        { err: error, paymentId: payment.id, refundId: refund.id },
        'Refund outcome unknown: left PENDING for an admin to check at the gateway',
      );
      return null;
    }
  }

  /** The gateway's order id is normally saved with the successful attempt; ask again if it is missing. */
  private async lookUpProviderOrderId(
    reservation: Reservation,
  ): Promise<string | null> {
    const { payment, attempt, provider, credentials } = reservation;
    if (!attempt.providerSessionId) return null;
    try {
      const status = await provider.getPaymentStatus(
        {
          mode: payment.mode,
          sessionId: attempt.providerSessionId,
          orderReference: attempt.providerReference,
          currency: payment.amount.currency.code,
        },
        credentials,
      );
      return status.providerOrderId ?? null;
    } catch {
      return null;
    }
  }

  private settle(
    paymentId: string,
    refundId: string,
    result: ProviderRefundResult,
  ): Promise<Payment> {
    return retryOnConcurrentModification(async () => {
      const payment = await this.reload(paymentId);
      const now = this.clock.now();
      if (result.status === 'SUCCEEDED') {
        payment.completeRefund(refundId, result.providerRefundId ?? null, now);
      } else if (result.status === 'FAILED') {
        payment.failRefund(
          refundId,
          {
            code: result.failureCode ?? 'PROVIDER_DECLINED',
            message: result.failureMessage,
          },
          now,
        );
      } else if (result.providerRefundId) {
        payment.recordRefundReference(refundId, result.providerRefundId, now);
      } else {
        return payment;
      }
      await this.payments.save(payment);
      return payment;
    });
  }

  private async reload(paymentId: string): Promise<Payment> {
    const payment = await this.payments.findById(paymentId);
    if (!payment) {
      throw new DomainError('PAYMENT_NOT_FOUND', 'Payment not found');
    }
    return payment;
  }
}
