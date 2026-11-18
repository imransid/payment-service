import type { Clock } from '../../../../shared/domain/clock.js';
import { Money } from '../../../../shared/domain/money.js';
import type { CreateCheckoutInput } from '../../application/payment-provider.port.js';
import { ProviderRequestError } from '../../application/provider-request.error.js';
import { describeProviderContract } from '../payment-provider.contract.js';
import { FakePaymentProvider } from './fake-payment.provider.js';

class FixedClock implements Clock {
  constructor(public current: Date) {}
  now(): Date {
    return this.current;
  }
}

const NOW = new Date('2026-10-28T12:00:00Z');

function checkoutInput(
  overrides: Partial<CreateCheckoutInput> = {},
): CreateCheckoutInput {
  return {
    mode: 'test',
    orderReference: 'att_1',
    amount: Money.ofMinor(10000, 'EGP'),
    customer: { email: 'customer@example.com', reference: 'cust-1' },
    language: 'en',
    returnUrl: 'http://localhost:8086/v1/checkout/return/att_1',
    webhookUrl: 'http://localhost:8086/v1/webhooks/fake/conn',
    expiresAt: new Date('2026-10-28T13:00:00Z'),
    ...overrides,
  };
}

describe('FakePaymentProvider', () => {
  const setup = () => {
    const clock = new FixedClock(NOW);
    return {
      clock,
      fake: new FakePaymentProvider('http://localhost:8086', clock),
    };
  };

  it('creates a pending session with a local checkout URL', async () => {
    const { fake } = setup();

    const result = await fake.createCheckout(checkoutInput(), {
      behaviour: 'normal',
    });

    expect(result.checkoutUrl).toBe(
      `http://localhost:8086/v1/testing/fake-gateway/sessions/${result.sessionId}`,
    );
    const status = await fake.getPaymentStatus(
      {
        mode: 'test',
        sessionId: result.sessionId,
        orderReference: 'att_1',
        currency: 'EGP',
      },
      {},
    );
    expect(status.status).toBe('PENDING');
  });

  it('reports success with the paid amount after the customer pays', async () => {
    const { fake } = setup();
    const { sessionId } = await fake.createCheckout(checkoutInput(), {});

    fake.complete(sessionId, 'success');
    const status = await fake.getPaymentStatus(
      { mode: 'test', sessionId, orderReference: 'att_1', currency: 'EGP' },
      {},
    );

    expect(status.status).toBe('SUCCEEDED');
    expect(status.paidAmount?.equals(Money.ofMinor(10000, 'EGP'))).toBe(true);
    expect(status.providerTransactionId).toMatch(/^fake_tx_/);
  });

  it('can pay a different amount, to test the amount check', async () => {
    const { fake } = setup();
    const { sessionId } = await fake.createCheckout(checkoutInput(), {});

    fake.complete(sessionId, 'success', 5000);

    expect(fake.getSession(sessionId)?.paidAmount?.amountMinor).toBe(5000);
  });

  it('expires a pending session once its time is up', async () => {
    const { fake, clock } = setup();
    const { sessionId } = await fake.createCheckout(checkoutInput(), {});

    clock.current = new Date('2026-10-28T13:00:01Z');
    const status = await fake.getPaymentStatus(
      { mode: 'test', sessionId, orderReference: 'att_1', currency: 'EGP' },
      {},
    );

    expect(status.status).toBe('EXPIRED');
  });

  it('fails with a retryable error when configured as unavailable', async () => {
    const { fake } = setup();

    await expect(
      fake.createCheckout(checkoutInput(), { behaviour: 'unavailable' }),
    ).rejects.toMatchObject({ retryable: true });
    await expect(
      fake.createCheckout(checkoutInput(), { behaviour: 'unavailable' }),
    ).rejects.toBeInstanceOf(ProviderRequestError);
  });

  it('refunds up to the paid amount and no further', async () => {
    const { fake } = setup();
    const { sessionId } = await fake.createCheckout(checkoutInput(), {});
    const session = fake.complete(sessionId, 'success');
    const refund = (minor: number) =>
      fake.refund(
        {
          mode: 'test',
          refundId: 'r',
          providerOrderId: session.providerOrderId,
          providerTransactionId: null,
          amount: Money.ofMinor(minor, 'EGP'),
        },
        {},
      );

    expect((await refund(4000)).status).toBe('SUCCEEDED');
    expect((await refund(6000)).status).toBe('SUCCEEDED');
    expect((await refund(1)).status).toBe('FAILED');
  });

  it('accepts only its documented credential switches', () => {
    const { fake } = setup();

    expect(fake.validateCredentials({})).toEqual({ behaviour: 'normal' });
    expect(fake.validateCredentials({ behaviour: 'unavailable' })).toEqual({
      behaviour: 'unavailable',
    });
    expect(() => fake.validateCredentials({ secretKey: 'x' })).toThrow();
    expect(() => fake.validateCredentials({ behaviour: 'broken' })).toThrow();
    expect(fake.validateCredentials({ refunds: 'pending' })).toEqual({
      behaviour: 'normal',
      refunds: 'pending',
    });
    expect(() => fake.validateCredentials({ refunds: 'sometimes' })).toThrow();
    expect(() => fake.validateCredentials({ refunds: 1 })).toThrow();
  });

  describe('configured refund outcomes', () => {
    const refundWith = (refunds: string) => {
      const { fake } = setup();
      return fake.refund(
        {
          mode: 'test',
          refundId: 'r',
          providerOrderId: 'any',
          providerTransactionId: null,
          amount: Money.ofMinor(100, 'EGP'),
        },
        { behaviour: 'normal', refunds },
      );
    };

    it('declines every refund with "decline"', async () => {
      expect(await refundWith('decline')).toMatchObject({
        status: 'FAILED',
        failureCode: 'FAKE_DECLINED',
      });
    });

    it('leaves every refund pending with "pending"', async () => {
      expect(await refundWith('pending')).toMatchObject({
        status: 'PENDING',
        providerRefundId: expect.stringMatching(/^fake_refund_/),
      });
    });

    it('gives no answer with "unavailable" (a retryable error: outcome unknown)', async () => {
      const error = await refundWith('unavailable').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProviderRequestError);
      expect((error as ProviderRequestError).retryable).toBe(true);
    });
  });
});

// The shared rules every adapter must follow. The fake gateway calls no API and sends no
// webhooks, so only the capability, credential and "no webhooks" rules apply.
describeProviderContract('fake', {
  makeAdapter: () =>
    new FakePaymentProvider('http://localhost:8086', new FixedClock(NOW)),
  credentials: {},
});
