import type { Money } from '../../../shared/domain/money.js';

export type AttemptStatus =
  'PENDING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

/** Why a PENDING attempt is still pending. ON_HOLD: authorised, held for review at the gateway. */
export type AttemptPendingReason = 'ON_HOLD';

export interface PaymentAttemptProps {
  id: string;
  gatewayConnectionId: string;
  provider: string;
  /** Our order reference at the gateway. Unique per attempt: gateways reject reused ones. */
  providerReference: string;
  providerSessionId: string | null;
  providerOrderId: string | null;
  providerTransactionId: string | null;
  checkoutUrl: string | null;
  status: AttemptStatus;
  pendingReason: AttemptPendingReason | null;
  failureCode: string | null;
  failureMessage: string | null;
  /** What the gateway says was paid, once it reports success. */
  paidAmount: Money | null;
  expiresAt: Date;
  createdAt: Date;
}

/**
 * One try at one gateway (one checkout session). Lives inside the Payment aggregate:
 * only Payment changes it, so the payment's status and its attempts always agree.
 */
export class PaymentAttempt {
  private constructor(private props: PaymentAttemptProps) {}

  static restore(props: PaymentAttemptProps): PaymentAttempt {
    return new PaymentAttempt({ ...props });
  }

  get id(): string {
    return this.props.id;
  }
  get gatewayConnectionId(): string {
    return this.props.gatewayConnectionId;
  }
  get provider(): string {
    return this.props.provider;
  }
  get providerReference(): string {
    return this.props.providerReference;
  }
  get providerSessionId(): string | null {
    return this.props.providerSessionId;
  }
  get providerOrderId(): string | null {
    return this.props.providerOrderId;
  }
  get providerTransactionId(): string | null {
    return this.props.providerTransactionId;
  }
  get checkoutUrl(): string | null {
    return this.props.checkoutUrl;
  }
  get status(): AttemptStatus {
    return this.props.status;
  }
  get pendingReason(): AttemptPendingReason | null {
    return this.props.pendingReason;
  }
  get failureCode(): string | null {
    return this.props.failureCode;
  }
  get failureMessage(): string | null {
    return this.props.failureMessage;
  }
  get paidAmount(): Money | null {
    return this.props.paidAmount;
  }
  get expiresAt(): Date {
    return this.props.expiresAt;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }

  get isFinal(): boolean {
    return this.props.status !== 'PENDING';
  }

  /** Remembers gateway ids as they become known (order id, transaction id). Never erases one. */
  recordReferences(refs: {
    providerOrderId?: string;
    providerTransactionId?: string;
  }): void {
    this.props.providerOrderId =
      refs.providerOrderId ?? this.props.providerOrderId;
    this.props.providerTransactionId =
      refs.providerTransactionId ?? this.props.providerTransactionId;
  }

  /** The gateway holds the payment for review. Returns false if it was already known. */
  markOnHold(): boolean {
    if (this.props.pendingReason === 'ON_HOLD') return false;
    this.props.pendingReason = 'ON_HOLD';
    return true;
  }

  markSucceeded(paidAmount: Money | null): void {
    this.props.status = 'SUCCEEDED';
    this.props.pendingReason = null;
    this.props.paidAmount = paidAmount;
    this.props.failureCode = null;
    this.props.failureMessage = null;
  }

  markEnded(
    status: 'FAILED' | 'EXPIRED' | 'CANCELLED',
    failure?: { code?: string; message?: string },
  ): void {
    this.props.status = status;
    this.props.pendingReason = null;
    this.props.failureCode = failure?.code ?? this.props.failureCode;
    this.props.failureMessage = failure?.message ?? this.props.failureMessage;
  }

  toProps(): PaymentAttemptProps {
    return { ...this.props };
  }
}
