import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PaymentProviderPort } from '../src/modules/gateways/application/payment-provider.port.js';
import { ProviderRegistry } from '../src/modules/gateways/application/provider-registry.js';
import { ReconciliationJob } from '../src/modules/reconciliation/application/reconciliation.job.js';
import { CLOCK } from '../src/shared/domain/clock.js';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { TEST_ADMIN_KEY } from './utils/admin.js';
import { createTestApp } from './utils/create-test-app.js';
import { FakeKashier, signedKashierWebhook } from './utils/fake-kashier.js';
import { createPayingApp, paymentBody, postPayment } from './utils/payments.js';
import { TestClock } from './utils/test-clock.js';

const PAYMENT_API_KEY = 'e2e-kashier-payment-api-key';
const KASHIER_CONNECTION = {
  provider: 'kashier',
  mode: 'test',
  priority: 10,
  credentials: {
    secretKey: 'e2e-kashier-secret',
    apiKey: PAYMENT_API_KEY,
    merchantId: 'MID-1-1',
  },
};
const FAKE_CONNECTION = {
  provider: 'fake',
  mode: 'test',
  priority: 20,
  credentials: {},
};

/**
 * Safety net for the provider-switching work (docs/payments/provider-switch-plan.md, step 1).
 * Rule: switching an app to another gateway changes new payments only. A payment started on
 * Kashier keeps using Kashier for its webhooks, reconciliation and refunds, and the new
 * gateway never hears about it. Passes on today's code; must keep passing after every step.
 */
describe('switching an app to another gateway (safety net)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let reconciliation: ReconciliationJob;
  let fakeGateway: PaymentProviderPort;
  const clock = new TestClock();
  const kashier = new FakeKashier();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp({
      configure: (builder) =>
        builder
          .overrideProvider(CLOCK)
          .useValue(clock)
          .overrideProvider(HttpClient)
          .useValue(new HttpClient(kashier.fetch, () => Promise.resolve())),
    });
    prisma = app.get(PrismaService);
    reconciliation = app.get(ReconciliationJob);
    fakeGateway = app.get(ProviderRegistry).get('fake');
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  beforeEach(() => {
    clock.reset();
    kashier.down = false;
  });

  /** A payment started on whatever gateway the app uses now, still pending. */
  async function startPayment(apiKey: string) {
    const created = await postPayment(app, apiKey, paymentBody()).expect(201);
    const attempt = created.body.payment.attempts[0] as {
      id: string;
      provider: string;
    };
    return {
      paymentId: created.body.paymentId as string,
      attemptId: attempt.id,
      provider: attempt.provider,
    };
  }

  const statusOf = async (apiKey: string, paymentId: string) =>
    (
      await http()
        .get(`/v1/payments/${paymentId}`)
        .set('x-api-key', apiKey)
        .expect(200)
    ).body.status as string;

  /**
   * Runs reconciliation "later" until the payment leaves PENDING. Other test files run their own
   * reconciliation against the same database and may stamp this attempt first, so the clock
   * moves on by one recheck interval per run instead of only once.
   */
  async function reconcileUntilSettled(apiKey: string, paymentId: string) {
    for (let run = 0; run < 10; run++) {
      clock.advanceMinutes(11);
      await reconciliation.runOnce();
      const status = await statusOf(apiKey, paymentId);
      if (status !== 'PENDING') return status;
    }
    throw new Error('Reconciliation never settled the payment');
  }

  it.each([
    {
      how: 'the other gateway gets a better priority',
      target: 'fake' as const,
      change: { priority: 5 },
    },
    {
      how: 'the Kashier connection is disabled',
      target: 'kashier' as const,
      change: { isEnabled: false },
    },
  ])('keeps old payments on Kashier when $how', async ({ target, change }) => {
    const createCheckout = vi.spyOn(fakeGateway, 'createCheckout');
    const getPaymentStatus = vi.spyOn(fakeGateway, 'getPaymentStatus');
    const refund = vi.spyOn(fakeGateway, 'refund');
    const { apiKey, clientAppId, connectionIds } = await createPayingApp(app, [
      KASHIER_CONNECTION,
      FAKE_CONNECTION,
    ]);
    const [kashierConnectionId, fakeConnectionId] = connectionIds as [
      string,
      string,
    ];

    // Before the switch: two payments start on Kashier.
    const paidByWebhook = await startPayment(apiKey);
    const paidLate = await startPayment(apiKey);
    expect([paidByWebhook.provider, paidLate.provider]).toEqual([
      'kashier',
      'kashier',
    ]);

    // The switch.
    const switched = target === 'fake' ? fakeConnectionId : kashierConnectionId;
    await http()
      .patch(
        `/v1/admin/client-apps/${clientAppId}/gateway-connections/${switched}`,
      )
      .set('x-admin-key', TEST_ADMIN_KEY)
      .send(change)
      .expect(200);

    // New payments go to the other gateway.
    const next = await startPayment(apiKey);
    expect(next.provider).toBe('fake');

    // 1. A Kashier webhook for an old payment is still verified and confirmed with Kashier.
    kashier.setStatus(paidByWebhook.attemptId, 'PAID');
    const webhook = signedKashierWebhook(PAYMENT_API_KEY, {
      orderReference: paidByWebhook.attemptId,
    });
    await http()
      .post(`/v1/webhooks/kashier/${kashierConnectionId}`)
      .set('content-type', 'application/json')
      .set('x-kashier-signature', webhook.signature)
      .send(webhook.body)
      .expect(200);
    expect(await statusOf(apiKey, paidByWebhook.paymentId)).toBe('SUCCEEDED');

    // 2. Reconciliation still asks Kashier about an old payment.
    kashier.setStatus(paidLate.attemptId, 'PAID');
    const [lateSessionId] = kashier.sessionFor(paidLate.attemptId);
    const beforeReconciliation = kashier.requests.length;
    expect(await reconcileUntilSettled(apiKey, paidLate.paymentId)).toBe(
      'SUCCEEDED',
    );
    expect(
      kashier.requests
        .slice(beforeReconciliation)
        .some(
          (sent) =>
            sent.method === 'GET' &&
            sent.url.endsWith(`/v3/payment/sessions/${lateSessionId}/payment`),
        ),
    ).toBe(true);

    // 3. A refund of an old payment still goes to Kashier, with the Kashier order id.
    const [, paidSession] = kashier.sessionFor(paidByWebhook.attemptId);
    const refunded = await http()
      .post(`/v1/payments/${paidByWebhook.paymentId}/refunds`)
      .set('x-api-key', apiKey)
      .set('idempotency-key', randomUUID())
      .send({ amount: 2500 })
      .expect(201);
    expect(refunded.body.status).toBe('SUCCEEDED');
    expect(kashier.refunds.map((call) => call.orderId)).toContain(
      paidSession.orderId,
    );

    // 4. The other gateway never heard about the old payments.
    const oldReferences = [paidByWebhook.attemptId, paidLate.attemptId];
    const askedFake = [
      ...createCheckout.mock.calls,
      ...getPaymentStatus.mock.calls,
    ].map(([input]) => input.orderReference);
    for (const reference of oldReferences) {
      expect(askedFake).not.toContain(reference);
    }
    expect(refund.mock.calls.map(([input]) => input.refundId)).not.toContain(
      refunded.body.refundId,
    );
    const oldAttempts = await prisma.paymentAttempt.findMany({
      where: {
        paymentId: { in: [paidByWebhook.paymentId, paidLate.paymentId] },
      },
    });
    expect(oldAttempts).toHaveLength(2);
    for (const attempt of oldAttempts) {
      expect(attempt).toMatchObject({
        provider: 'kashier',
        gatewayConnectionId: kashierConnectionId,
      });
    }

    vi.restoreAllMocks();
  });
});
