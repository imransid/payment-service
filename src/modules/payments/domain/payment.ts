import { AggregateRoot } from '../../../shared/domain/aggregate-root.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { Money } from '../../../shared/domain/money.js';
import { PaymentAttempt } from './payment-attempt.js';
import type { PaymentDomainEvent, PaymentEventType } from './payment-events.js';
import {
  assertTransition,
  canTransition,
  type PaymentStatus,
} from './payment-status.js';
import { Refund } from './refund.js';

export type PaymentMode = 'test' | 'live';
export type PaymentLanguage = 'en' | 'ar';

export interface PaymentCustomer {
  email: string;
  reference: string;
  name: string | null;
  phone: string | null;
}

/** Marketplace seller (for example a Go Style salon). */
export interface PaymentPayee {
  /** The client app's own id for the seller. */
  reference: string;
  /** The seller's account at the gateway (Kashier: connected account MID), if any. */
  providerAccountRef: string | null;
}

export interface PaymentProps {
  id: string;
  clientAppId: string;
  mode: PaymentMode;
  externalOrderId: string;
  amount: Money;
  status: PaymentStatus;
  description: string | null;
  customer: PaymentCustomer;
  payee: PaymentPayee | null;
  metadata: Record<string, unknown> | null;
  returnUrl: string;
  language: PaymentLanguage;
  reviewReason: string | null;
  version: number;
  attempts: PaymentAttempt[];
  refunds: Refund[];
  createdAt: Date;
  updatedAt: Date;
}

export interface NewPaymentInput {
  id: string;
  clientAppId: string;
  mode: PaymentMode;
  externalOrderId: string;
  amount: Money;
  description?: string | null;
  customer: PaymentCustomer;
  payee?: PaymentPayee | null;
  metadata?: Record<string, unknown> | null;
  returnUrl: string;
  language?: PaymentLanguage;
}

export interface StartedAttemptInput {
  id: string;
  gatewayConnectionId: string;
  provider: string;
  providerReference: string;
  providerSessionId: string;
  checkoutUrl: string;
  expiresAt: Date;
}

export interface FailedCheckoutInput {
  id: string;
  gatewayConnectionId: string;
  provider: string;
  providerReference: string;
  failureCode: string;
  failureMessage: string;
  expiresAt: Date;
}

/** What a gateway says about one attempt, already translated to our words by the adapter. */
export interface AttemptOutcome {
  /** ON_HOLD: authorised but held for review at the gateway. The payment stays PENDING. */
  status:
    'PENDING' | 'ON_HOLD' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';
  paidAmount?: Money;
  providerOrderId?: string;
  providerTransactionId?: string;
  failureCode?: string;
  failureMessage?: string;
}

export type ReviewResolution = 'SUCCEEDED' | 'CANCELLED' | 'REFUNDED';

/**
 * The Payment aggregate: one payment of a client app's order, with its attempts and refunds.
 * Every status change goes through this class, which checks the transition table and the
 * business rules (late success, double charge, amount integrity, refund totals, review).
 * Pure TypeScript: no NestJS, no Prisma, no HTTP.
 */
export class Payment extends AggregateRoot<PaymentDomainEvent> {
  private constructor(private props: PaymentProps) {
    super();
  }

  static create(input: NewPaymentInput, now: Date): Payment {
    if (input.amount.isZero()) {
      throw new DomainError(
        'INVALID_AMOUNT',
        'A payment amount must be more than zero',
      );
    }
    if (!input.externalOrderId.trim()) {
      throw new DomainError(
        'INVALID_EXTERNAL_ORDER_ID',
        'externalOrderId must not be empty',
      );
    }
    if (input.payee && !input.payee.reference.trim()) {
      throw new DomainError(
        'INVALID_PAYEE',
        'payee.reference must not be empty',
      );
    }
    const payment = new Payment({
      id: input.id,
      clientAppId: input.clientAppId,
      mode: input.mode,
      externalOrderId: input.externalOrderId,
      amount: input.amount,
      status: 'CREATED',
      description: input.description ?? null,
      customer: input.customer,
      payee: input.payee ?? null,
      metadata: input.metadata ?? null,
      returnUrl: input.returnUrl,
      language: input.language ?? 'en',
      reviewReason: null,
      version: 0,
      attempts: [],
      refunds: [],
      createdAt: now,
      updatedAt: now,
    });
    payment.emit('PaymentCreated', now);
    return payment;
  }

  static restore(props: PaymentProps): Payment {
    return new Payment({
      ...props,
      attempts: [...props.attempts],
      refunds: [...props.refunds],
    });
  }

  // --- Reading ---

  get id(): string {
    return this.props.id;
  }
  get clientAppId(): string {
    return this.props.clientAppId;
  }
  get mode(): PaymentMode {
    return this.props.mode;
  }
  get externalOrderId(): string {
    return this.props.externalOrderId;
  }
  get amount(): Money {
    return this.props.amount;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get description(): string | null {
    return this.props.description;
  }
  get customer(): PaymentCustomer {
    return this.props.customer;
  }
  get payee(): PaymentPayee | null {
    return this.props.payee;
  }
  get metadata(): Record<string, unknown> | null {
    return this.props.metadata;
  }
  get returnUrl(): string {
    return this.props.returnUrl;
  }
  get language(): PaymentLanguage {
    return this.props.language;
  }
  get reviewReason(): string | null {
    return this.props.reviewReason;
  }
  /** Optimistic locking: the version this object was loaded with. */
  get version(): number {
    return this.props.version;
  }
  get attempts(): readonly PaymentAttempt[] {
    return this.props.attempts;
  }
  get refunds(): readonly Refund[] {
    return this.props.refunds;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  /** The latest attempt that got a checkout session. Earlier ones were replaced by a retry. */
  get currentAttempt(): PaymentAttempt | undefined {
    return [...this.props.attempts]
      .reverse()
      .find((attempt) => attempt.providerSessionId !== null);
  }

  get pendingAttempt(): PaymentAttempt | undefined {
    return this.props.attempts.find((attempt) => attempt.status === 'PENDING');
  }

  /** Sum of refunds that went through. */
  get refundedAmount(): Money {
    return this.sumRefunds((refund) => refund.status === 'SUCCEEDED');
  }

  /** What can still be refunded: the amount minus refunds that went through or are in progress. */
  get refundableAmount(): Money {
    if (this.status !== 'SUCCEEDED' && this.status !== 'PARTIALLY_REFUNDED') {
      return Money.zero(this.amount.currency);
    }
    const reserved = this.sumRefunds((refund) => refund.status !== 'FAILED');
    return reserved.isGreaterThan(this.amount)
      ? Money.zero(this.amount.currency)
      : this.amount.subtract(reserved);
  }

  /** A new checkout can start when nothing is pending and the payment is CREATED, FAILED or EXPIRED. */
  get canStartAttempt(): boolean {
    return !this.pendingAttempt && canTransition(this.status, 'PENDING');
  }

  findAttempt(attemptId: string): PaymentAttempt {
    const attempt = this.props.attempts.find(
      (candidate) => candidate.id === attemptId,
    );
    if (!attempt) {
      throw new DomainError(
        'ATTEMPT_NOT_FOUND',
        'No such attempt on this payment',
      );
    }
    return attempt;
  }

  findRefund(refundId: string): Refund {
    const refund = this.props.refunds.find(
      (candidate) => candidate.id === refundId,
    );
    if (!refund) {
      throw new DomainError(
        'REFUND_NOT_FOUND',
        'No such refund on this payment',
      );
    }
    return refund;
  }

  // --- Attempts ---

  /** A gateway refused to create a checkout. The attempt is kept for the record; the status does not change. */
  recordFailedCheckout(input: FailedCheckoutInput, now: Date): void {
    this.assertCanStartAttempt();
    this.props.attempts.push(
      PaymentAttempt.restore({
        id: input.id,
        gatewayConnectionId: input.gatewayConnectionId,
        provider: input.provider,
        providerReference: input.providerReference,
        providerSessionId: null,
        providerOrderId: null,
        providerTransactionId: null,
        checkoutUrl: null,
        status: 'FAILED',
        pendingReason: null,
        failureCode: input.failureCode,
        failureMessage: input.failureMessage,
        paidAmount: null,
        expiresAt: input.expiresAt,
        createdAt: now,
      }),
    );
    this.touch(now);
  }

  /** A gateway created a checkout session: the payment waits for the customer (PENDING). */
  startAttempt(input: StartedAttemptInput, now: Date): PaymentAttempt {
    this.assertCanStartAttempt();
    const attempt = PaymentAttempt.restore({
      ...input,
      providerOrderId: null,
      providerTransactionId: null,
      status: 'PENDING',
      pendingReason: null,
      failureCode: null,
      failureMessage: null,
      paidAmount: null,
      createdAt: now,
    });
    this.props.attempts.push(attempt);
    this.transitionTo('PENDING', now);
    return attempt;
  }

  /**
   * Applies what the gateway says about one attempt (from a verified webhook, the return page
   * double check or reconciliation). Returns true when the payment or attempt changed.
   * Safe to call twice with the same news: the second call changes nothing.
   */
  applyAttemptOutcome(
    attemptId: string,
    outcome: AttemptOutcome,
    now: Date,
  ): boolean {
    const attempt = this.findAttempt(attemptId);
    attempt.recordReferences(outcome);
    switch (outcome.status) {
      case 'PENDING':
        this.touch(now);
        return false;
      case 'ON_HOLD':
        return this.applyHold(attempt, now);
      case 'SUCCEEDED':
        return this.applySuccess(attempt, outcome.paidAmount ?? null, now);
      default:
        return this.applyEnd(attempt, outcome.status, outcome, now);
    }
  }

  /** Held for review at the gateway: still pending, but the client app is told once. */
  private applyHold(attempt: PaymentAttempt, now: Date): boolean {
    if (attempt.isFinal || !attempt.markOnHold()) return false;
    this.touch(now);
    if (this.status === 'PENDING' && this.currentAttempt?.id === attempt.id) {
      this.emit('PaymentOnHold', now, {
        attemptId: attempt.id,
        provider: attempt.provider,
      });
    }
    return true;
  }

  private applySuccess(
    attempt: PaymentAttempt,
    paid: Money | null,
    now: Date,
  ): boolean {
    if (attempt.status === 'SUCCEEDED') return false; // already known
    attempt.markSucceeded(paid);
    this.touch(now);

    const anotherSucceeded = this.props.attempts.some(
      (other) => other.id !== attempt.id && other.status === 'SUCCEEDED',
    );
    if (anotherSucceeded) {
      this.moveToReview(
        'DOUBLE_CHARGE',
        `Attempt ${attempt.id} succeeded, but another attempt of this payment had already succeeded`,
        now,
      );
      return true;
    }
    if (this.status === 'CANCELLED') {
      this.moveToReview(
        'PAID_AFTER_CANCEL',
        `Attempt ${attempt.id} succeeded after the payment was cancelled`,
        now,
      );
      return true;
    }
    if (!paid || !paid.equals(this.amount)) {
      this.moveToReview(
        'AMOUNT_MISMATCH',
        `Expected ${this.amount.toString()}, the gateway reported ${paid ? paid.toString() : 'no amount'}`,
        now,
      );
      return true;
    }
    if (this.status === 'REQUIRES_REVIEW') {
      this.moveToReview(
        'PAID_DURING_REVIEW',
        `Attempt ${attempt.id} succeeded`,
        now,
      );
      return true;
    }
    // PENDING, or a late success on a FAILED or EXPIRED payment.
    this.transitionTo('SUCCEEDED', now);
    this.emit('PaymentSucceeded', now, {
      attemptId: attempt.id,
      provider: attempt.provider,
      paidAmountMinor: paid.amountMinor,
    });
    return true;
  }

  private applyEnd(
    attempt: PaymentAttempt,
    status: 'FAILED' | 'EXPIRED' | 'CANCELLED',
    failure: { failureCode?: string; failureMessage?: string },
    now: Date,
  ): boolean {
    // A final attempt never changes again; in particular a success is never downgraded.
    if (attempt.isFinal) return false;
    attempt.markEnded(status, {
      code: failure.failureCode,
      message: failure.failureMessage,
    });
    this.touch(now);

    // Only the current attempt decides the payment's fate. An old attempt ending changes nothing.
    if (this.status === 'PENDING' && this.currentAttempt?.id === attempt.id) {
      const target = status === 'EXPIRED' ? 'EXPIRED' : 'FAILED';
      this.transitionTo(target, now);
      this.emit(
        target === 'EXPIRED' ? 'PaymentExpired' : 'PaymentFailed',
        now,
        {
          attemptId: attempt.id,
          provider: attempt.provider,
          failureCode: attempt.failureCode,
        },
      );
    }
    return true;
  }

  // --- Cancel ---

  /** The client app gives up on the payment. Only before it succeeded (CREATED or PENDING). */
  cancel(now: Date): void {
    if (this.status !== 'CREATED' && this.status !== 'PENDING') {
      throw new DomainError(
        'INVALID_STATUS_TRANSITION',
        `A ${this.status} payment cannot be cancelled`,
        { from: this.status, to: 'CANCELLED' },
      );
    }
    this.pendingAttempt?.markEnded('CANCELLED', {
      code: 'CANCELLED_BY_CLIENT',
      message: 'The client app cancelled the payment',
    });
    this.transitionTo('CANCELLED', now);
    this.emit('PaymentCancelled', now, { cancelledBy: 'client_app' });
  }

  // --- Refunds ---

  /** Reserves a refund (PENDING) before the gateway is called, so two refunds can never exceed the amount. */
  requestRefund(
    input: { id: string; amount: Money; reason: string | null },
    now: Date,
  ): Refund {
    if (this.status !== 'SUCCEEDED' && this.status !== 'PARTIALLY_REFUNDED') {
      throw new DomainError(
        'PAYMENT_NOT_REFUNDABLE',
        `Only a succeeded payment can be refunded (this one is ${this.status})`,
      );
    }
    if (!input.amount.currency.equals(this.amount.currency)) {
      throw new DomainError(
        'CURRENCY_MISMATCH',
        `The refund must be in ${this.amount.currency.code}`,
      );
    }
    if (input.amount.isZero()) {
      throw new DomainError(
        'INVALID_REFUND_AMOUNT',
        'A refund must be more than zero',
      );
    }
    const refundable = this.refundableAmount;
    if (input.amount.isGreaterThan(refundable)) {
      throw new DomainError(
        'REFUND_EXCEEDS_REFUNDABLE',
        `At most ${refundable.toString()} can still be refunded`,
        { refundableMinor: refundable.amountMinor },
      );
    }
    const refund = Refund.restore({
      id: input.id,
      attemptId:
        this.props.attempts.find((a) => a.status === 'SUCCEEDED')?.id ?? null,
      amount: input.amount,
      reason: input.reason,
      status: 'PENDING',
      providerRefundId: null,
      failureCode: null,
      failureMessage: null,
      isExternal: false,
      createdAt: now,
    });
    this.props.refunds.push(refund);
    this.touch(now);
    return refund;
  }

  completeRefund(
    refundId: string,
    providerRefundId: string | null,
    now: Date,
  ): void {
    const refund = this.findRefund(refundId);
    if (refund.status !== 'PENDING') return; // already settled
    refund.markSucceeded(providerRefundId);
    this.touch(now);
    // A payment that went into review keeps its status; the refund is still recorded and reported.
    if (this.status !== 'REQUIRES_REVIEW') {
      this.transitionTo(
        this.refundedAmount.equals(this.amount)
          ? 'REFUNDED'
          : 'PARTIALLY_REFUNDED',
        now,
      );
    }
    this.emit('PaymentRefunded', now, this.refundData(refund));
  }

  failRefund(
    refundId: string,
    failure: { code?: string; message?: string },
    now: Date,
  ): void {
    const refund = this.findRefund(refundId);
    if (refund.status !== 'PENDING') return;
    refund.markFailed(failure);
    this.touch(now);
    this.emit('RefundFailed', now, {
      ...this.refundData(refund),
      failureCode: refund.failureCode,
      failureMessage: refund.failureMessage,
    });
  }

  /** The gateway accepted the refund but has not finished it: it stays PENDING, with the gateway's reference. */
  recordRefundReference(
    refundId: string,
    providerRefundId: string,
    now: Date,
  ): void {
    const refund = this.findRefund(refundId);
    if (refund.status !== 'PENDING') return;
    refund.recordProviderRefundId(providerRefundId);
    this.touch(now);
  }

  /**
   * An admin settles a refund stuck in PENDING (the gateway said "pending" or never answered),
   * after checking the gateway dashboard. A note is always required. SUCCEEDED needs the gateway's
   * refund reference, unless the gateway already gave one.
   */
  resolvePendingRefund(
    refundId: string,
    input: {
      outcome: 'SUCCEEDED' | 'FAILED';
      note: string;
      gatewayRefundReference?: string;
    },
    now: Date,
  ): void {
    const refund = this.findRefund(refundId);
    if (refund.status !== 'PENDING') {
      throw new DomainError(
        'REFUND_NOT_PENDING',
        `Only a PENDING refund can be resolved (this one is ${refund.status})`,
      );
    }
    const note = input.note.trim();
    if (!note) {
      throw new DomainError(
        'RESOLUTION_NOTE_REQUIRED',
        'A reason note is required',
      );
    }
    if (input.outcome === 'FAILED') {
      this.failRefund(
        refundId,
        { code: 'RESOLVED_BY_ADMIN', message: note },
        now,
      );
      return;
    }
    const reference =
      input.gatewayRefundReference?.trim() || refund.providerRefundId;
    if (!reference) {
      throw new DomainError(
        'GATEWAY_REFUND_REFERENCE_REQUIRED',
        'Confirming a refund needs the refund reference from the gateway',
      );
    }
    this.completeRefund(refundId, reference, now);
  }

  // --- Review ---

  /**
   * An admin decides what happened to a payment in review. A note is always required.
   * REFUNDED records a refund already made outside the service (the gateway refund reference is required).
   */
  resolveReview(
    input: {
      target: ReviewResolution;
      note: string;
      gatewayRefundReference?: string;
      refundId?: string;
    },
    now: Date,
  ): void {
    if (this.status !== 'REQUIRES_REVIEW') {
      throw new DomainError(
        'PAYMENT_NOT_IN_REVIEW',
        `Only a payment in REQUIRES_REVIEW can be resolved (this one is ${this.status})`,
      );
    }
    if (!input.note.trim()) {
      throw new DomainError(
        'REVIEW_NOTE_REQUIRED',
        'A reason note is required',
      );
    }

    if (input.target === 'REFUNDED') {
      if (!input.gatewayRefundReference?.trim() || !input.refundId) {
        throw new DomainError(
          'GATEWAY_REFUND_REFERENCE_REQUIRED',
          'Resolving to REFUNDED needs the refund reference from the gateway',
        );
      }
      const remaining = this.amount.isGreaterThan(this.refundedAmount)
        ? this.amount.subtract(this.refundedAmount)
        : Money.zero(this.amount.currency);
      const refund = Refund.restore({
        id: input.refundId,
        attemptId:
          this.props.attempts.find((a) => a.status === 'SUCCEEDED')?.id ?? null,
        amount: remaining,
        reason: input.note,
        status: 'SUCCEEDED',
        providerRefundId: input.gatewayRefundReference.trim(),
        failureCode: null,
        failureMessage: null,
        isExternal: true,
        createdAt: now,
      });
      this.props.refunds.push(refund);
      this.transitionTo('REFUNDED', now);
      this.emit('PaymentRefunded', now, {
        ...this.refundData(refund),
        resolvedByAdmin: true,
        note: input.note,
      });
      return;
    }

    this.transitionTo(input.target, now);
    this.emit(
      input.target === 'SUCCEEDED' ? 'PaymentSucceeded' : 'PaymentCancelled',
      now,
      {
        resolvedByAdmin: true,
        note: input.note,
      },
    );
  }

  // --- Internals ---

  private assertCanStartAttempt(): void {
    if (this.pendingAttempt) {
      throw new DomainError(
        'ATTEMPT_ALREADY_PENDING',
        'This payment already has a checkout in progress',
      );
    }
    assertTransition(this.status, 'PENDING');
  }

  private moveToReview(code: string, detail: string, now: Date): void {
    this.props.reviewReason = `${code}: ${detail}`;
    if (this.status !== 'REQUIRES_REVIEW')
      this.transitionTo('REQUIRES_REVIEW', now);
    this.touch(now);
    this.emit('PaymentRequiresReview', now, {
      reasonCode: code,
      reason: detail,
    });
  }

  private transitionTo(status: PaymentStatus, now: Date): void {
    assertTransition(this.props.status, status);
    this.props.status = status;
    this.touch(now);
  }

  private touch(now: Date): void {
    this.props.updatedAt = now;
  }

  private sumRefunds(include: (refund: Refund) => boolean): Money {
    return this.props.refunds
      .filter(include)
      .reduce(
        (sum, refund) => sum.add(refund.amount),
        Money.zero(this.amount.currency),
      );
  }

  private refundData(refund: Refund): Record<string, unknown> {
    return {
      refundId: refund.id,
      refundAmountMinor: refund.amount.amountMinor,
      refundStatus: refund.status,
      refundedAmountMinor: this.refundedAmount.amountMinor,
      isExternal: refund.isExternal,
    };
  }

  private emit(
    type: PaymentEventType,
    now: Date,
    data: Record<string, unknown> = {},
  ): void {
    this.raise({
      type,
      paymentId: this.id,
      clientAppId: this.clientAppId,
      occurredAt: now,
      data: {
        paymentId: this.id,
        externalOrderId: this.externalOrderId,
        status: this.status,
        amountMinor: this.amount.amountMinor,
        currency: this.amount.currency.code,
        mode: this.mode,
        ...data,
      },
    });
  }

  /** Called by the repository after a successful save: the stored version moved up by one. */
  markSaved(): void {
    this.props.version += 1;
  }

  /** Plain data for the repository. */
  toProps(): PaymentProps {
    return {
      ...this.props,
      attempts: [...this.props.attempts],
      refunds: [...this.props.refunds],
    };
  }
}
