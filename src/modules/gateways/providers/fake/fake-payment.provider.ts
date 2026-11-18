import { randomUUID } from 'node:crypto';
import type { Clock } from '../../../../shared/domain/clock.js';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { Money } from '../../../../shared/domain/money.js';
import type {
  CheckoutResult,
  CreateCheckoutInput,
  DecryptedCredentials,
  NormalizedPaymentStatus,
  NormalizedProviderEvent,
  PaymentProviderPort,
  ProviderCapabilities,
  ProviderPaymentStatus,
  ProviderRefundResult,
  RefundInput,
  StatusInput,
  WebhookHeaders,
} from '../../application/payment-provider.port.js';
import { ProviderRequestError } from '../../application/provider-request.error.js';

export type FakeOutcome = 'success' | 'failure' | 'expire' | 'cancel';

export interface FakeSession {
  sessionId: string;
  orderReference: string;
  amount: Money;
  status: NormalizedPaymentStatus;
  paidAmount?: Money;
  providerOrderId: string;
  transactionId?: string;
  returnUrl: string;
  expiresAt: Date;
  refundedMinor: number;
}

const BEHAVIOURS: readonly string[] = ['normal', 'unavailable'];
const REFUND_BEHAVIOURS: readonly string[] = [
  'normal',
  'decline',
  'pending',
  'unavailable',
];

/**
 * A pretend gateway for local testing and e2e tests: no network, no real money.
 * Sessions live in memory (lost on restart). The "customer" pays through
 * FakePaymentProvider.complete(), which the Testing: Fake Gateway endpoints call.
 * Only registered when FAKE_PROVIDER_ENABLED=true, which env validation refuses in production.
 *
 * Credentials: {} for a normal gateway. Optional switches for tests:
 * - "behaviour": "unavailable": every checkout fails with a retryable error (tests fallback);
 * - "refunds": "decline" | "pending" | "unavailable": every refund is declined, stays pending,
 *   or gets no answer (outcome unknown).
 */
export class FakePaymentProvider implements PaymentProviderPort {
  readonly name = 'fake';
  private readonly sessions = new Map<string, FakeSession>();

  constructor(
    private readonly publicBaseUrl: string,
    private readonly clock: Clock,
  ) {}

  capabilities(): ProviderCapabilities {
    return {
      refunds: true,
      partialRefunds: true,
      connectedAccounts: true,
      currencies: ['EGP', 'USD', 'EUR', 'GBP', 'SAR', 'AED'],
      methods: ['card'],
      credentialFields: [
        'behaviour (optional: "normal" or "unavailable")',
        'refunds (optional: "normal", "decline", "pending" or "unavailable")',
      ],
      // Sessions report EXPIRED once expiresAt has passed.
      enforcesCheckoutExpiry: true,
      // The fake gateway never sends webhooks; this profile only keeps the port complete.
      webhook: {
        routing: 'per-connection-url',
        duplicateStatus: 409,
        bodyFormats: ['json'],
      },
    };
  }

  /** One pretend merchant account for every fake connection. */
  accountRef(_credentials: DecryptedCredentials): string {
    return 'fake';
  }

  validateCredentials(input: unknown): DecryptedCredentials {
    const value = (input ?? {}) as Record<string, unknown>;
    const behaviour = value['behaviour'] ?? 'normal';
    const refunds = value['refunds'] ?? 'normal';
    if (
      typeof value !== 'object' ||
      Object.keys(value).some(
        (key) => key !== 'behaviour' && key !== 'refunds',
      ) ||
      typeof behaviour !== 'string' ||
      !BEHAVIOURS.includes(behaviour) ||
      typeof refunds !== 'string' ||
      !REFUND_BEHAVIOURS.includes(refunds)
    ) {
      throw new DomainError(
        'INVALID_CREDENTIALS',
        'Fake gateway credentials are {}, optionally with "behaviour": "unavailable" and "refunds": "decline", "pending" or "unavailable"',
      );
    }
    // Stored as given: "refunds" only when the admin set it.
    return value['refunds'] === undefined
      ? { behaviour }
      : { behaviour, refunds };
  }

  createCheckout(
    input: CreateCheckoutInput,
    credentials: DecryptedCredentials,
  ): Promise<CheckoutResult> {
    if (credentials['behaviour'] === 'unavailable') {
      return Promise.reject(
        new ProviderRequestError(
          'fake',
          'Fake gateway is unavailable (configured)',
          true,
          {
            httpStatus: 503,
          },
        ),
      );
    }
    const sessionId = `fake_sess_${randomUUID()}`;
    this.sessions.set(sessionId, {
      sessionId,
      orderReference: input.orderReference,
      amount: input.amount,
      status: 'PENDING',
      providerOrderId: `fake_order_${randomUUID()}`,
      returnUrl: input.returnUrl,
      expiresAt: input.expiresAt,
      refundedMinor: 0,
    });
    return Promise.resolve({
      sessionId,
      checkoutUrl: `${this.publicBaseUrl}/v1/testing/fake-gateway/sessions/${sessionId}`,
      expiresAt: input.expiresAt,
      raw: { sessionId, status: 'PENDING' },
    });
  }

  getPaymentStatus(
    input: StatusInput,
    _credentials: DecryptedCredentials,
  ): Promise<ProviderPaymentStatus> {
    const session = input.sessionId
      ? this.sessions.get(input.sessionId)
      : undefined;
    if (!session) {
      return Promise.reject(
        new ProviderRequestError('fake', 'Unknown fake session', false, {
          httpStatus: 404,
        }),
      );
    }
    if (session.status === 'PENDING' && session.expiresAt <= this.clock.now()) {
      session.status = 'EXPIRED';
    }
    return Promise.resolve({
      status: session.status,
      providerStatus: session.status,
      paidAmount: session.paidAmount,
      providerOrderId: session.providerOrderId,
      providerTransactionId: session.transactionId,
      raw: { status: session.status },
    });
  }

  refund(
    input: RefundInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderRefundResult> {
    switch (credentials['refunds']) {
      case 'decline':
        return Promise.resolve({
          status: 'FAILED',
          failureCode: 'FAKE_DECLINED',
          failureMessage: 'Fake gateway declined the refund (configured)',
          raw: { status: 'FAILED' },
        });
      case 'pending':
        return Promise.resolve({
          status: 'PENDING',
          providerRefundId: `fake_refund_${randomUUID()}`,
          raw: { status: 'PENDING' },
        });
      case 'unavailable':
        return Promise.reject(
          new ProviderRequestError(
            'fake',
            'Fake gateway did not answer the refund (configured); it may or may not have been made',
            true,
            { httpStatus: 504 },
          ),
        );
    }
    const session = [...this.sessions.values()].find(
      (candidate) => candidate.providerOrderId === input.providerOrderId,
    );
    const paid = session?.paidAmount?.amountMinor ?? 0;
    if (!session || session.refundedMinor + input.amount.amountMinor > paid) {
      return Promise.resolve({
        status: 'FAILED',
        failureMessage: 'Fake gateway: nothing left to refund',
        raw: { status: 'FAILED' },
      });
    }
    session.refundedMinor += input.amount.amountMinor;
    const providerRefundId = `fake_refund_${randomUUID()}`;
    return Promise.resolve({
      status: 'SUCCEEDED',
      providerRefundId,
      raw: { status: 'SUCCEEDED', providerRefundId },
    });
  }

  // The fake gateway never sends webhooks: status arrives through the return page or reconciliation.
  verifyWebhook(
    _rawBody: Buffer,
    _headers: WebhookHeaders,
    _credentials: DecryptedCredentials,
  ): boolean {
    return false;
  }

  parseWebhook(_body: unknown): NormalizedProviderEvent {
    throw new ProviderRequestError(
      'fake',
      'The fake gateway sends no webhooks',
      false,
    );
  }

  // --- Test controls, used by the Testing: Fake Gateway endpoints and tests ---

  getSession(sessionId: string): FakeSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * What the customer does on the fake checkout page. "success" can pay a different amount
   * (paidAmountMinor) to test the amount integrity check.
   */
  complete(
    sessionId: string,
    outcome: FakeOutcome,
    paidAmountMinor?: number,
  ): FakeSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new DomainError(
        'FAKE_SESSION_NOT_FOUND',
        'Unknown fake checkout session',
      );
    }
    if (session.status !== 'PENDING') {
      throw new DomainError(
        'FAKE_SESSION_ALREADY_COMPLETED',
        `This fake session is already ${session.status}`,
      );
    }
    switch (outcome) {
      case 'success':
        session.status = 'SUCCEEDED';
        session.paidAmount = Money.ofMinor(
          paidAmountMinor ?? session.amount.amountMinor,
          session.amount.currency,
        );
        session.transactionId = `fake_tx_${randomUUID()}`;
        break;
      case 'failure':
        session.status = 'FAILED';
        break;
      case 'expire':
        session.status = 'EXPIRED';
        break;
      case 'cancel':
        session.status = 'CANCELLED';
        break;
    }
    return session;
  }
}
