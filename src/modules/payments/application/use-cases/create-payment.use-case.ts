import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { Money } from '../../../../shared/domain/money.js';
import { ClientAppRepository } from '../../../client-apps/application/client-app.repository.js';
import { isReturnUrlAllowed } from '../../../client-apps/domain/return-origin.js';
import { GatewaySelector } from '../../../gateways/application/gateway-selector.js';
import { Payment, type PaymentLanguage } from '../../domain/payment.js';
import { PaymentRepository } from '../../domain/payment.repository.js';
import { CheckoutStarter } from '../checkout-starter.js';

export interface CreatePaymentInput {
  externalOrderId: string;
  amountMinor: number;
  currency: string;
  customer: { email: string; reference: string; name?: string; phone?: string };
  description?: string;
  metadata?: Record<string, unknown>;
  returnUrl: string;
  provider?: string;
  language?: PaymentLanguage;
  payee?: { reference: string; providerAccountRef?: string };
}

/**
 * Creates a payment and its first checkout.
 * Order of checks: return URL allowlist, amount and currency, gateway selection, then the
 * payment is stored (one payment per order: duplicates get 409), then the checkout starts.
 */
@Injectable()
export class CreatePaymentUseCase {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly clientApps: ClientAppRepository,
    private readonly selector: GatewaySelector,
    private readonly checkout: CheckoutStarter,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    clientApp: AuthenticatedClientApp,
    input: CreatePaymentInput,
  ): Promise<Payment> {
    const app = await this.clientApps.findById(clientApp.id);
    const allowedOrigins =
      app?.returnOrigins.map((origin) => origin.origin) ?? [];
    if (!isReturnUrlAllowed(input.returnUrl, allowedOrigins)) {
      throw new DomainError(
        'RETURN_URL_NOT_ALLOWED',
        'returnUrl must start with one of the allowed return origins of this client app (see GET /v1/client-app)',
      );
    }

    const amount = Money.ofMinor(input.amountMinor, input.currency);
    const candidates = await this.selector.select({
      clientAppId: clientApp.id,
      mode: clientApp.mode,
      currency: amount.currency.code,
      requestedProvider: input.provider,
      needsConnectedAccount: Boolean(input.payee?.providerAccountRef),
    });

    const payment = Payment.create(
      {
        id: randomUUID(),
        clientAppId: clientApp.id,
        mode: clientApp.mode,
        externalOrderId: input.externalOrderId,
        amount,
        description: input.description ?? null,
        customer: {
          email: input.customer.email,
          reference: input.customer.reference,
          name: input.customer.name ?? null,
          phone: input.customer.phone ?? null,
        },
        payee: input.payee
          ? {
              reference: input.payee.reference,
              providerAccountRef: input.payee.providerAccountRef ?? null,
            }
          : null,
        metadata: input.metadata ?? null,
        returnUrl: input.returnUrl,
        language: input.language ?? 'en',
      },
      this.clock.now(),
    );
    await this.payments.add(payment);
    await this.checkout.start(payment, candidates);
    return payment;
  }
}
