import { DomainError } from '../../../shared/domain/domain-error.js';
import { Money } from '../../../shared/domain/money.js';
import { type AttemptOutcome, Payment } from './payment.js';
import type { PaymentEventType } from './payment-events.js';

const T0 = new Date('2026-10-28T10:00:00Z');
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const egp = (minor: number) => Money.ofMinor(minor, 'EGP');

let sequence = 0;
const nextId = (prefix: string) => `${prefix}_${++sequence}`;

function newPayment(amountMinor = 10000): Payment {
  const payment = Payment.create(
    {
      id: nextId('pay'),
      clientAppId: 'app_1',
      mode: 'test',
      externalOrderId: nextId('order'),
      amount: egp(amountMinor),
      customer: {
        email: 'customer@example.com',
        reference: 'cust_1',
        name: null,
        phone: null,
      },
      returnUrl: 'https://shop.example.com/done',
    },
    T0,
  );
  payment.pullEvents();
  return payment;
}

function start(payment: Payment, at = later(1)): string {
  const id = nextId('att');
  payment.startAttempt(
    {
      id,
      gatewayConnectionId: 'conn_1',
      provider: 'fake',
      providerReference: id,
      providerSessionId: `sess_${id}`,
      checkoutUrl: `https://checkout.example.com/${id}`,
      expiresAt: later(60),
    },
    at,
  );
  return id;
}

const success = (amountMinor = 10000): AttemptOutcome => ({
  status: 'SUCCEEDED',
  paidAmount: egp(amountMinor),
  providerTransactionId: 'tx_1',
});

const eventTypes = (payment: Payment): PaymentEventType[] =>
  payment.pullEvents().map((event) => event.type);

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : 'NOT_A_DOMAIN_ERROR';
  }
  return undefined;
}

/** A payment whose first attempt failed and whose second attempt is pending. */
function retried(): { payment: Payment; first: string; second: string } {
  const payment = newPayment();
  const first = start(payment);
  payment.applyAttemptOutcome(first, { status: 'FAILED' }, later(2));
  const second = start(payment, later(3));
  payment.pullEvents();
  return { payment, first, second };
}

describe('Payment', () => {
  describe('create', () => {
    it('starts CREATED and raises PaymentCreated', () => {
      const payment = Payment.create(
        {
          id: 'pay_x',
          clientAppId: 'app_1',
          mode: 'test',
          externalOrderId: 'order_x',
          amount: egp(10000),
          customer: {
            email: 'a@b.co',
            reference: 'c',
            name: null,
            phone: null,
          },
          returnUrl: 'https://shop.example.com',
          payee: { reference: 'salon_7', providerAccountRef: 'MID-1-2' },
        },
        T0,
      );

      expect(payment.status).toBe('CREATED');
      expect(payment.payee).toEqual({
        reference: 'salon_7',
        providerAccountRef: 'MID-1-2',
      });
      const [event] = payment.pullEvents();
      expect(event).toMatchObject({
        type: 'PaymentCreated',
        paymentId: 'pay_x',
        data: { status: 'CREATED', amountMinor: 10000, currency: 'EGP' },
      });
    });

    it('refuses a zero amount, an empty order id and an empty payee reference', () => {
      const base = {
        id: 'p',
        clientAppId: 'a',
        mode: 'test' as const,
        externalOrderId: 'o',
        amount: egp(1),
        customer: { email: 'a@b.co', reference: 'c', name: null, phone: null },
        returnUrl: 'https://shop.example.com',
      };
      expect(
        codeOf(() => Payment.create({ ...base, amount: egp(0) }, T0)),
      ).toBe('INVALID_AMOUNT');
      expect(
        codeOf(() => Payment.create({ ...base, externalOrderId: ' ' }, T0)),
      ).toBe('INVALID_EXTERNAL_ORDER_ID');
      expect(
        codeOf(() =>
          Payment.create(
            { ...base, payee: { reference: '', providerAccountRef: null } },
            T0,
          ),
        ),
      ).toBe('INVALID_PAYEE');
    });
  });

  describe('attempts', () => {
    it('goes PENDING when a checkout starts', () => {
      const payment = newPayment();
      const attemptId = start(payment);

      expect(payment.status).toBe('PENDING');
      expect(payment.currentAttempt?.id).toBe(attemptId);
      expect(payment.canStartAttempt).toBe(false);
    });

    it('records a failed checkout without changing the status, and can still start one', () => {
      const payment = newPayment();
      payment.recordFailedCheckout(
        {
          id: 'att_failed',
          gatewayConnectionId: 'conn_down',
          provider: 'fake',
          providerReference: 'att_failed',
          failureCode: 'PROVIDER_UNAVAILABLE',
          failureMessage: 'down',
          expiresAt: later(60),
        },
        T0,
      );

      expect(payment.status).toBe('CREATED');
      expect(payment.attempts[0]?.status).toBe('FAILED');
      expect(payment.currentAttempt).toBeUndefined();
      start(payment);
      expect(payment.status).toBe('PENDING');
      expect(payment.attempts).toHaveLength(2);
    });

    it('refuses a second checkout while one is pending', () => {
      const payment = newPayment();
      start(payment);

      expect(codeOf(() => start(payment))).toBe('ATTEMPT_ALREADY_PENDING');
    });

    it('refuses a new checkout once succeeded', () => {
      const payment = newPayment();
      payment.applyAttemptOutcome(start(payment), success(), later(2));

      expect(codeOf(() => start(payment))).toBe('INVALID_STATUS_TRANSITION');
    });

    it('stores gateway ids as they arrive, without erasing known ones', () => {
      const payment = newPayment();
      const attemptId = start(payment);

      payment.applyAttemptOutcome(
        attemptId,
        { status: 'PENDING', providerOrderId: 'ko_1' },
        later(2),
      );
      payment.applyAttemptOutcome(attemptId, { status: 'PENDING' }, later(3));

      expect(payment.findAttempt(attemptId).providerOrderId).toBe('ko_1');
      expect(payment.status).toBe('PENDING');
    });
  });

  describe('success', () => {
    it('succeeds when the gateway confirms the exact amount', () => {
      const payment = newPayment();
      const attemptId = start(payment);

      expect(payment.applyAttemptOutcome(attemptId, success(), later(2))).toBe(
        true,
      );

      expect(payment.status).toBe('SUCCEEDED');
      expect(payment.findAttempt(attemptId).providerTransactionId).toBe('tx_1');
      expect(eventTypes(payment)).toEqual(['PaymentSucceeded']);
    });

    it('ignores the same success a second time (webhook and return page both report it)', () => {
      const payment = newPayment();
      const attemptId = start(payment);
      payment.applyAttemptOutcome(attemptId, success(), later(2));
      payment.pullEvents();

      expect(payment.applyAttemptOutcome(attemptId, success(), later(3))).toBe(
        false,
      );
      expect(eventTypes(payment)).toEqual([]);
    });

    it('never downgrades a success when a failure arrives later', () => {
      const payment = newPayment();
      const attemptId = start(payment);
      payment.applyAttemptOutcome(attemptId, success(), later(2));

      expect(
        payment.applyAttemptOutcome(attemptId, { status: 'FAILED' }, later(3)),
      ).toBe(false);
      expect(payment.status).toBe('SUCCEEDED');
    });

    it.each([
      ['a different amount', success(5000)],
      [
        'another currency',
        { status: 'SUCCEEDED', paidAmount: Money.ofMinor(10000, 'USD') },
      ],
      ['no amount at all', { status: 'SUCCEEDED' }],
    ] as const)(
      'goes to REQUIRES_REVIEW when the gateway reports %s',
      (_label, outcome) => {
        const payment = newPayment();
        payment.applyAttemptOutcome(
          start(payment),
          outcome as AttemptOutcome,
          later(2),
        );

        expect(payment.status).toBe('REQUIRES_REVIEW');
        expect(payment.reviewReason).toMatch(/^AMOUNT_MISMATCH/);
        expect(eventTypes(payment)).toEqual(['PaymentRequiresReview']);
      },
    );
  });

  describe('on hold', () => {
    it('stays PENDING, remembers why, and tells the client app once', () => {
      const payment = newPayment();
      payment.pullEvents();
      const attemptId = start(payment);
      payment.pullEvents();

      expect(
        payment.applyAttemptOutcome(attemptId, { status: 'ON_HOLD' }, later(2)),
      ).toBe(true);
      expect(
        payment.applyAttemptOutcome(attemptId, { status: 'ON_HOLD' }, later(3)),
      ).toBe(false);

      expect(payment.status).toBe('PENDING');
      expect(payment.findAttempt(attemptId).pendingReason).toBe('ON_HOLD');
      expect(eventTypes(payment)).toEqual(['PaymentOnHold']);
    });

    it('clears the reason once the gateway decides', () => {
      const payment = newPayment();
      const attemptId = start(payment);
      payment.applyAttemptOutcome(attemptId, { status: 'ON_HOLD' }, later(2));

      payment.applyAttemptOutcome(attemptId, success(), later(30));

      expect(payment.status).toBe('SUCCEEDED');
      expect(payment.findAttempt(attemptId).pendingReason).toBeNull();
    });

    it('never puts a finished attempt on hold', () => {
      const payment = newPayment();
      const attemptId = start(payment);
      payment.applyAttemptOutcome(attemptId, { status: 'FAILED' }, later(2));

      expect(
        payment.applyAttemptOutcome(attemptId, { status: 'ON_HOLD' }, later(3)),
      ).toBe(false);
      expect(payment.findAttempt(attemptId).pendingReason).toBeNull();
    });
  });

  describe('failure and expiry', () => {
    it('fails when the current attempt fails', () => {
      const payment = newPayment();
      payment.applyAttemptOutcome(
        start(payment),
        { status: 'FAILED', failureCode: 'DECLINED' },
        later(2),
      );

      expect(payment.status).toBe('FAILED');
      expect(eventTypes(payment)).toEqual(['PaymentFailed']);
    });

    it('expires when the current attempt expires', () => {
      const payment = newPayment();
      payment.applyAttemptOutcome(
        start(payment),
        { status: 'EXPIRED' },
        later(70),
      );

      expect(payment.status).toBe('EXPIRED');
      expect(eventTypes(payment)).toEqual(['PaymentExpired']);
    });

    it('treats a gateway-cancelled attempt as a failure the customer can retry', () => {
      const payment = newPayment();
      payment.applyAttemptOutcome(
        start(payment),
        { status: 'CANCELLED' },
        later(2),
      );

      expect(payment.status).toBe('FAILED');
      expect(payment.canStartAttempt).toBe(true);
    });

    it.each(['FAILED', 'EXPIRED'] as const)(
      'can retry from %s with a new attempt',
      (status) => {
        const payment = newPayment();
        payment.applyAttemptOutcome(start(payment), { status }, later(2));

        const second = start(payment);

        expect(payment.status).toBe('PENDING');
        expect(payment.currentAttempt?.id).toBe(second);
      },
    );

    it('ignores an old attempt ending again while a newer one is pending', () => {
      const { payment, first } = retried();

      expect(
        payment.applyAttemptOutcome(first, { status: 'EXPIRED' }, later(4)),
      ).toBe(false);
      expect(payment.status).toBe('PENDING');
      expect(eventTypes(payment)).toEqual([]);
    });
  });

  describe('late success', () => {
    it.each(['FAILED', 'EXPIRED'] as const)(
      'turns a %s payment into SUCCEEDED when its old attempt reports success with the right amount',
      (status) => {
        const payment = newPayment();
        const attemptId = start(payment);
        payment.applyAttemptOutcome(attemptId, { status }, later(2));
        payment.pullEvents();

        expect(
          payment.applyAttemptOutcome(attemptId, success(), later(5)),
        ).toBe(true);

        expect(payment.status).toBe('SUCCEEDED');
        expect(eventTypes(payment)).toEqual(['PaymentSucceeded']);
      },
    );

    it('sends a late success with the wrong amount to review', () => {
      const payment = newPayment();
      const attemptId = start(payment);
      payment.applyAttemptOutcome(attemptId, { status: 'EXPIRED' }, later(2));

      payment.applyAttemptOutcome(attemptId, success(9000), later(5));

      expect(payment.status).toBe('REQUIRES_REVIEW');
      expect(payment.reviewReason).toMatch(/^AMOUNT_MISMATCH/);
    });

    it('succeeds when an old attempt pays while a retry is pending', () => {
      const { payment, first } = retried();

      payment.applyAttemptOutcome(first, success(), later(4));

      expect(payment.status).toBe('SUCCEEDED');
      expect(eventTypes(payment)).toEqual(['PaymentSucceeded']);
    });
  });

  describe('double charge', () => {
    it('goes to review when a second attempt also succeeds', () => {
      const { payment, first, second } = retried();
      payment.applyAttemptOutcome(first, success(), later(4));
      payment.pullEvents();

      payment.applyAttemptOutcome(second, success(), later(5));

      expect(payment.status).toBe('REQUIRES_REVIEW');
      expect(payment.reviewReason).toMatch(/^DOUBLE_CHARGE/);
      expect(eventTypes(payment)).toEqual(['PaymentRequiresReview']);
    });

    it.each(['PARTIALLY_REFUNDED', 'REFUNDED'] as const)(
      'goes to review even when the payment is already %s',
      (status) => {
        const { payment, first, second } = retried();
        payment.applyAttemptOutcome(second, success(), later(4));
        const refund = payment.requestRefund(
          {
            id: nextId('ref'),
            amount: egp(status === 'REFUNDED' ? 10000 : 1000),
            reason: null,
          },
          later(5),
        );
        payment.completeRefund(refund.id, 'kr_1', later(6));
        expect(payment.status).toBe(status);
        payment.pullEvents();

        payment.applyAttemptOutcome(first, success(), later(7));

        expect(payment.status).toBe('REQUIRES_REVIEW');
        expect(payment.reviewReason).toMatch(/^DOUBLE_CHARGE/);
      },
    );

    it('stays in review when more news arrives, with the newest reason', () => {
      const { payment, first, second } = retried();
      payment.applyAttemptOutcome(second, success(5000), later(4)); // amount mismatch
      expect(payment.status).toBe('REQUIRES_REVIEW');
      payment.pullEvents();

      payment.applyAttemptOutcome(first, success(), later(5));

      expect(payment.status).toBe('REQUIRES_REVIEW');
      expect(payment.reviewReason).toMatch(/^DOUBLE_CHARGE/);
      expect(eventTypes(payment)).toEqual(['PaymentRequiresReview']);
    });
  });

  describe('cancel', () => {
    it.each(['CREATED', 'PENDING'] as const)(
      'cancels a %s payment',
      (status) => {
        const payment = newPayment();
        if (status === 'PENDING') start(payment);

        payment.cancel(later(2));

        expect(payment.status).toBe('CANCELLED');
        expect(eventTypes(payment)).toEqual(['PaymentCancelled']);
      },
    );

    it('cancels the pending attempt with it', () => {
      const payment = newPayment();
      const attemptId = start(payment);

      payment.cancel(later(2));

      expect(payment.findAttempt(attemptId).status).toBe('CANCELLED');
    });

    it('sends a success after cancel to review: the customer may have paid', () => {
      const payment = newPayment();
      const attemptId = start(payment);
      payment.cancel(later(2));
      payment.pullEvents();

      payment.applyAttemptOutcome(attemptId, success(), later(3));

      expect(payment.status).toBe('REQUIRES_REVIEW');
      expect(payment.reviewReason).toMatch(/^PAID_AFTER_CANCEL/);
      expect(eventTypes(payment)).toEqual(['PaymentRequiresReview']);
    });

    it.each(['SUCCEEDED', 'FAILED'] as const)(
      'refuses to cancel a %s payment',
      (status) => {
        const payment = newPayment();
        payment.applyAttemptOutcome(
          start(payment),
          status === 'SUCCEEDED' ? success() : { status: 'FAILED' },
          later(2),
        );

        expect(codeOf(() => payment.cancel(later(3)))).toBe(
          'INVALID_STATUS_TRANSITION',
        );
      },
    );
  });

  describe('refunds', () => {
    function paidPayment(amountMinor = 10000): Payment {
      const payment = newPayment(amountMinor);
      payment.applyAttemptOutcome(
        start(payment),
        success(amountMinor),
        later(2),
      );
      payment.pullEvents();
      return payment;
    }
    const refund = (payment: Payment, minor: number) =>
      payment.requestRefund(
        { id: nextId('ref'), amount: egp(minor), reason: 'customer asked' },
        later(5),
      );

    it('refunds in part, then in full', () => {
      const payment = paidPayment();

      const first = refund(payment, 4000);
      payment.completeRefund(first.id, 'kr_1', later(6));
      expect(payment.status).toBe('PARTIALLY_REFUNDED');

      const second = refund(payment, 6000);
      payment.completeRefund(second.id, 'kr_2', later(7));
      expect(payment.status).toBe('REFUNDED');
      expect(payment.refundedAmount.amountMinor).toBe(10000);
      expect(eventTypes(payment)).toEqual([
        'PaymentRefunded',
        'PaymentRefunded',
      ]);
    });

    it('allows several partial refunds in a row', () => {
      const payment = paidPayment();
      for (const minor of [1000, 2000, 3000]) {
        payment.completeRefund(refund(payment, minor).id, null, later(6));
        expect(payment.status).toBe('PARTIALLY_REFUNDED');
      }
      expect(payment.refundableAmount.amountMinor).toBe(4000);
    });

    it('never refunds more than was paid, counting refunds still in progress', () => {
      const payment = paidPayment();
      refund(payment, 7000); // pending at the gateway

      expect(codeOf(() => refund(payment, 3001))).toBe(
        'REFUND_EXCEEDS_REFUNDABLE',
      );
      expect(codeOf(() => refund(payment, 3000))).toBeUndefined();
      expect(codeOf(() => refund(payment, 1))).toBe(
        'REFUND_EXCEEDS_REFUNDABLE',
      );
    });

    it('frees the amount again when a refund fails', () => {
      const payment = paidPayment();
      const failed = refund(payment, 10000);

      payment.failRefund(
        failed.id,
        { code: 'DECLINED', message: 'no' },
        later(6),
      );

      expect(payment.status).toBe('SUCCEEDED');
      expect(payment.refundableAmount.amountMinor).toBe(10000);
      expect(eventTypes(payment)).toEqual(['RefundFailed']);
    });

    it('settles a refund only once', () => {
      const payment = paidPayment();
      const settled = refund(payment, 1000);
      payment.completeRefund(settled.id, 'kr_1', later(6));
      payment.pullEvents();

      payment.completeRefund(settled.id, 'kr_1', later(7));
      payment.failRefund(settled.id, {}, later(7));

      expect(payment.findRefund(settled.id).status).toBe('SUCCEEDED');
      expect(eventTypes(payment)).toEqual([]);
    });

    it('keeps a refund the gateway has not finished PENDING, with its reference', () => {
      const payment = paidPayment();
      const pending = refund(payment, 4000);

      payment.recordRefundReference(pending.id, 'kr_pending', later(6));

      expect(payment.findRefund(pending.id)).toMatchObject({
        status: 'PENDING',
        providerRefundId: 'kr_pending',
      });
      expect(payment.status).toBe('SUCCEEDED');
      expect(payment.refundableAmount.amountMinor).toBe(6000);
      expect(eventTypes(payment)).toEqual([]);
    });

    describe('admin settles a pending refund', () => {
      it('confirms it with the gateway reference: the payment is refunded', () => {
        const payment = paidPayment();
        const pending = refund(payment, 10000);

        payment.resolvePendingRefund(
          pending.id,
          {
            outcome: 'SUCCEEDED',
            note: 'Seen in the Kashier dashboard',
            gatewayRefundReference: ' TX-1 ',
          },
          later(8),
        );

        expect(payment.findRefund(pending.id)).toMatchObject({
          status: 'SUCCEEDED',
          providerRefundId: 'TX-1',
        });
        expect(payment.status).toBe('REFUNDED');
        expect(eventTypes(payment)).toEqual(['PaymentRefunded']);
      });

      it('uses the reference the gateway already gave when none is entered', () => {
        const payment = paidPayment();
        const pending = refund(payment, 4000);
        payment.recordRefundReference(pending.id, 'kr_pending', later(6));

        payment.resolvePendingRefund(
          pending.id,
          { outcome: 'SUCCEEDED', note: 'Done at the gateway' },
          later(8),
        );

        expect(payment.findRefund(pending.id).providerRefundId).toBe(
          'kr_pending',
        );
        expect(payment.status).toBe('PARTIALLY_REFUNDED');
      });

      it('needs a gateway reference to confirm a refund that has none', () => {
        const payment = paidPayment();
        const pending = refund(payment, 4000);

        expect(
          codeOf(() =>
            payment.resolvePendingRefund(
              pending.id,
              {
                outcome: 'SUCCEEDED',
                note: 'Done',
                gatewayRefundReference: ' ',
              },
              later(8),
            ),
          ),
        ).toBe('GATEWAY_REFUND_REFERENCE_REQUIRED');
      });

      it('marks it FAILED with the note, and frees the amount again', () => {
        const payment = paidPayment();
        const pending = refund(payment, 10000);

        payment.resolvePendingRefund(
          pending.id,
          { outcome: 'FAILED', note: 'Not in the Kashier dashboard' },
          later(8),
        );

        expect(payment.findRefund(pending.id)).toMatchObject({
          status: 'FAILED',
          failureCode: 'RESOLVED_BY_ADMIN',
          failureMessage: 'Not in the Kashier dashboard',
        });
        expect(payment.status).toBe('SUCCEEDED');
        expect(payment.refundableAmount.amountMinor).toBe(10000);
        expect(eventTypes(payment)).toEqual(['RefundFailed']);
      });

      it('requires a note, and refuses a refund that is not pending', () => {
        const payment = paidPayment();
        const pending = refund(payment, 1000);
        expect(
          codeOf(() =>
            payment.resolvePendingRefund(
              pending.id,
              { outcome: 'FAILED', note: '  ' },
              later(8),
            ),
          ),
        ).toBe('RESOLUTION_NOTE_REQUIRED');

        payment.completeRefund(pending.id, 'kr_1', later(9));
        expect(
          codeOf(() =>
            payment.resolvePendingRefund(
              pending.id,
              { outcome: 'FAILED', note: 'late' },
              later(10),
            ),
          ),
        ).toBe('REFUND_NOT_PENDING');
        expect(
          codeOf(() =>
            payment.resolvePendingRefund(
              'nope',
              { outcome: 'FAILED', note: 'x' },
              later(10),
            ),
          ),
        ).toBe('REFUND_NOT_FOUND');
      });
    });

    it('refuses zero, other currencies and unpaid payments', () => {
      const payment = paidPayment();
      expect(codeOf(() => refund(payment, 0))).toBe('INVALID_REFUND_AMOUNT');
      expect(
        codeOf(() =>
          payment.requestRefund(
            { id: 'r', amount: Money.ofMinor(100, 'USD'), reason: null },
            T0,
          ),
        ),
      ).toBe('CURRENCY_MISMATCH');
      expect(codeOf(() => refund(newPayment(), 100))).toBe(
        'PAYMENT_NOT_REFUNDABLE',
      );
    });
  });

  describe('review resolution', () => {
    function inReview(): Payment {
      const payment = newPayment();
      payment.applyAttemptOutcome(start(payment), success(5000), later(2));
      payment.pullEvents();
      return payment;
    }

    it.each([
      ['SUCCEEDED', 'PaymentSucceeded'],
      ['CANCELLED', 'PaymentCancelled'],
    ] as const)('resolves to %s with a note and sends %s', (target, event) => {
      const payment = inReview();

      payment.resolveReview(
        { target, note: 'Checked with Kashier' },
        later(10),
      );

      expect(payment.status).toBe(target);
      const [raised] = payment.pullEvents();
      expect(raised).toMatchObject({
        type: event,
        data: { resolvedByAdmin: true, note: 'Checked with Kashier' },
      });
    });

    it('resolves to REFUNDED by recording the refund made outside the service', () => {
      const payment = inReview();

      payment.resolveReview(
        {
          target: 'REFUNDED',
          note: 'Refunded in the Kashier dashboard',
          gatewayRefundReference: 'KASHIER-REF-1',
          refundId: 'ref_ext',
        },
        later(10),
      );

      expect(payment.status).toBe('REFUNDED');
      expect(payment.findRefund('ref_ext')).toMatchObject({
        status: 'SUCCEEDED',
        isExternal: true,
        providerRefundId: 'KASHIER-REF-1',
      });
      expect(eventTypes(payment)).toEqual(['PaymentRefunded']);
    });

    it('needs a note, a gateway reference for REFUNDED, and a payment in review', () => {
      expect(
        codeOf(() =>
          inReview().resolveReview({ target: 'SUCCEEDED', note: ' ' }, T0),
        ),
      ).toBe('REVIEW_NOTE_REQUIRED');
      expect(
        codeOf(() =>
          inReview().resolveReview(
            { target: 'REFUNDED', note: 'x', refundId: 'r' },
            T0,
          ),
        ),
      ).toBe('GATEWAY_REFUND_REFERENCE_REQUIRED');
      expect(
        codeOf(() =>
          newPayment().resolveReview({ target: 'SUCCEEDED', note: 'x' }, T0),
        ),
      ).toBe('PAYMENT_NOT_IN_REVIEW');
    });

    it('cannot leave review any other way (no new checkout, no cancel)', () => {
      const payment = inReview();

      expect(codeOf(() => start(payment))).toBe('INVALID_STATUS_TRANSITION');
      expect(codeOf(() => payment.cancel(later(3)))).toBe(
        'INVALID_STATUS_TRANSITION',
      );
    });
  });
});
