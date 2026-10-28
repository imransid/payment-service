import type { Money } from '../../../shared/domain/money.js';

export type RefundStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface RefundProps {
  id: string;
  /** The succeeded attempt the money is returned from. */
  attemptId: string | null;
  amount: Money;
  reason: string | null;
  status: RefundStatus;
  providerRefundId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  /** Recorded by an admin for a refund done outside the service (for example in the Kashier dashboard). */
  isExternal: boolean;
  createdAt: Date;
}

/** One refund of a payment. Lives inside the Payment aggregate, which enforces the totals. */
export class Refund {
  private constructor(private props: RefundProps) {}

  static restore(props: RefundProps): Refund {
    return new Refund({ ...props });
  }

  get id(): string {
    return this.props.id;
  }
  get attemptId(): string | null {
    return this.props.attemptId;
  }
  get amount(): Money {
    return this.props.amount;
  }
  get reason(): string | null {
    return this.props.reason;
  }
  get status(): RefundStatus {
    return this.props.status;
  }
  get providerRefundId(): string | null {
    return this.props.providerRefundId;
  }
  get failureCode(): string | null {
    return this.props.failureCode;
  }
  get failureMessage(): string | null {
    return this.props.failureMessage;
  }
  get isExternal(): boolean {
    return this.props.isExternal;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }

  markSucceeded(providerRefundId: string | null): void {
    this.props.status = 'SUCCEEDED';
    this.props.providerRefundId =
      providerRefundId ?? this.props.providerRefundId;
  }

  /** The gateway's reference for a refund it accepted but has not finished. */
  recordProviderRefundId(providerRefundId: string): void {
    this.props.providerRefundId = providerRefundId;
  }

  markFailed(failure: { code?: string; message?: string }): void {
    this.props.status = 'FAILED';
    this.props.failureCode = failure.code ?? null;
    this.props.failureMessage = failure.message ?? null;
  }

  toProps(): RefundProps {
    return { ...this.props };
  }
}
