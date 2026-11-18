import { randomInt, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { ReconciliationJob } from '../src/modules/reconciliation/application/reconciliation.job.js';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { TEST_ADMIN_KEY } from './utils/admin.js';
import { createTestApp } from './utils/create-test-app.js';
import { FakeTelr, signedTelrAdvice } from './utils/fake-telr.js';
import { createPayingApp, paymentBody, postPayment } from './utils/payments.js';

const ADVICE_SECRET = 'e2e-telr-advice-secret';
const TELR_CONNECTION = {
  provider: 'telr',
  mode: 'test',
  priority: 10,
  credentials: {
    storeId: '15996',
    authKey: 'e2e-telr-auth-key',
    adviceSecret: ADVICE_SECRET,
    remoteKey: 'e2e-telr-remote-key',
  },
};

/**
 * Telr end to end: the real Telr adapter against a fake Telr API (test/utils/fake-telr.ts).
 * Covers checkout, the Transaction Advice (one URL per store, form body), on hold, the late
 * sweep, refunds, the account guard and the kill switch.
 */
describe('Telr (fake Telr API, real adapter)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let reconciliation: ReconciliationJob;
  const telr = new FakeTelr();
  const http = () => request(app.getHttpServer());
  const admin = (req: request.Test) =>
    req.set('x-admin-key', TEST_ADMIN_KEY).set('x-admin-actor', 'rafa');

  beforeAll(async () => {
    app = await createTestApp({
      configure: (builder) =>
        builder
          .overrideProvider(HttpClient)
          .useValue(new HttpClient(telr.fetch, () => Promise.resolve())),
    });
    prisma = app.get(PrismaService);
    reconciliation = app.get(ReconciliationJob);
  });

  afterAll(async () => {
    // The kill switch is deployment wide: never leave Telr switched off for other test files.
    await prisma.providerSetting.deleteMany({ where: { provider: 'telr' } });
    await app.close();
  });

  beforeEach(() => {
    telr.down = false;
  });

  async function telrPayment(
    connections: Array<Record<string, unknown>> = [TELR_CONNECTION],
  ) {
    const paying = await createPayingApp(app, connections);
    const created = await postPayment(app, paying.apiKey, paymentBody()).expect(
      201,
    );
    return {
      ...paying,
      paymentId: created.body.paymentId as string,
      attemptId: created.body.payment.attempts[0].id as string,
      checkoutUrl: created.body.checkoutUrl as string,
    };
  }

  const advise = (body: string) =>
    http()
      .post('/v1/webhooks/telr')
      .set('content-type', 'application/x-www-form-urlencoded')
      .send(body);

  const paymentOf = async (apiKey: string, paymentId: string) =>
    (
      await http()
        .get(`/v1/payments/${paymentId}`)
        .set('x-api-key', apiKey)
        .expect(200)
    ).body as { status: string; pendingReason: string | null };

  const eventTypes = async (paymentId: string) =>
    (
      await prisma.outboxEvent.findMany({ where: { aggregateId: paymentId } })
    ).map((event) => event.eventType);

  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000);

  /** Makes this attempt look older, instead of moving the clock (see reconcileNow). */
  const backdate = (attemptId: string, minutes: number) =>
    prisma.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        createdAt: minutesAgo(minutes),
        expiresAt: minutesAgo(minutes - 60),
      },
    });

  /**
   * Runs reconciliation at real time until the payment reaches `status`. Other test files run
   * their own job on the same database with moved clocks and may stamp this attempt first, so
   * its lastCheckedAt is cleared before each run. Moving our own clock far ahead would block
   * their attempts the same way.
   */
  async function reconcileNow(
    apiKey: string,
    paymentId: string,
    attemptId: string,
    status: string,
  ) {
    for (let run = 0; run < 5; run++) {
      await prisma.paymentAttempt.update({
        where: { id: attemptId },
        data: { lastCheckedAt: null },
      });
      await reconciliation.runOnce();
      if ((await paymentOf(apiKey, paymentId)).status === status) return;
    }
    throw new Error(`Reconciliation never reached ${status}`);
  }

  it('creates a Telr checkout and confirms the payment on return', async () => {
    const { apiKey, paymentId, attemptId, checkoutUrl } = await telrPayment();
    const [ref] = telr.orderFor(attemptId);
    expect(checkoutUrl).toBe(
      `https://secure.telr.com/gateway/process.html?o=${ref}`,
    );

    telr.setStatus(attemptId, 3);
    await http().get(`/v1/checkout/return/${attemptId}`).expect(303);

    expect((await paymentOf(apiKey, paymentId)).status).toBe('SUCCEEDED');
  });

  it('shows the per-store webhook URL on the connection', async () => {
    const { clientAppId, connectionIds } = await createPayingApp(app, [
      TELR_CONNECTION,
    ]);

    const connection = await admin(
      http().get(
        `/v1/admin/client-apps/${clientAppId}/gateway-connections/${connectionIds[0]}`,
      ),
    ).expect(200);

    expect(connection.body.webhookUrl).toBe(
      'http://localhost:8086/v1/webhooks/telr',
    );
  });

  describe('Transaction Advice', () => {
    it('verifies the form advice, confirms with Telr, and stores it without billing data', async () => {
      const { apiKey, paymentId, attemptId } = await telrPayment();
      telr.setStatus(attemptId, 3);

      const response = await advise(
        signedTelrAdvice(ADVICE_SECRET, {
          tran_store: '15996',
          tran_cartid: attemptId,
        }),
      ).expect(200);

      expect(response.text).toBe('');
      expect((await paymentOf(apiKey, paymentId)).status).toBe('SUCCEEDED');
      const stored = await prisma.providerWebhookEvent.findFirstOrThrow({
        where: { attemptId },
      });
      expect(stored).toMatchObject({
        status: 'PROCESSED',
        signatureValid: true,
      });
      expect(stored.payload).toMatchObject({ card_last4: '1111' });
      expect(stored.payload).not.toHaveProperty('bill_email');
    });

    it('answers a repeated advice with 200 (Telr retries anything else)', async () => {
      const { attemptId } = await telrPayment();
      telr.setStatus(attemptId, 3);
      const advice = signedTelrAdvice(ADVICE_SECRET, {
        tran_store: '15996',
        tran_cartid: attemptId,
      });

      await advise(advice).expect(200);
      await advise(advice).expect(200);
    });

    it('refuses an advice signed for another store (401) and changes nothing', async () => {
      const { apiKey, paymentId, attemptId } = await telrPayment();
      telr.setStatus(attemptId, 3);

      await advise(
        signedTelrAdvice(ADVICE_SECRET, {
          tran_store: '99999',
          tran_cartid: attemptId,
        }),
      ).expect(401);

      expect((await paymentOf(apiKey, paymentId)).status).toBe('PENDING');
    });

    it('answers 404 for a cart we do not know', async () => {
      await advise(
        signedTelrAdvice(ADVICE_SECRET, {
          tran_store: '15996',
          tran_cartid: randomUUID(),
        }),
      ).expect(404);
    });

    it('answers 503 when Telr cannot be asked, then processes the retry', async () => {
      const { apiKey, paymentId, attemptId } = await telrPayment();
      telr.setStatus(attemptId, 3);
      const advice = signedTelrAdvice(ADVICE_SECRET, {
        tran_store: '15996',
        tran_cartid: attemptId,
      });

      telr.down = true;
      await advise(advice).expect(503);
      telr.down = false;
      await advise(advice).expect(200);

      expect((await paymentOf(apiKey, paymentId)).status).toBe('SUCCEEDED');
    });
  });

  it('keeps a held payment PENDING (never expired), tells the app, then applies the decision', async () => {
    const { apiKey, paymentId, attemptId } = await telrPayment();
    telr.setStatus(attemptId, 2);
    await http().get(`/v1/checkout/return/${attemptId}`).expect(303);
    expect(await paymentOf(apiKey, paymentId)).toMatchObject({
      status: 'PENDING',
      pendingReason: 'ON_HOLD',
    });
    expect(await eventTypes(paymentId)).toContain('payment.on_hold');

    // Hours after the checkout expired, still held: reconciliation must not expire it.
    await backdate(attemptId, 180);
    await reconcileNow(apiKey, paymentId, attemptId, 'PENDING');
    expect(await paymentOf(apiKey, paymentId)).toMatchObject({
      status: 'PENDING',
      pendingReason: 'ON_HOLD',
    });

    // The merchant accepts it in Telr Merchant Admin.
    telr.setStatus(attemptId, 3);
    await reconcileNow(apiKey, paymentId, attemptId, 'SUCCEEDED');
    expect((await paymentOf(apiKey, paymentId)).pendingReason).toBeNull();
  });

  it('late sweep: a Telr order paid after we expired the checkout still counts', async () => {
    const { apiKey, paymentId, attemptId } = await telrPayment();

    // Our checkout (60 min) expired 6 minutes ago while Telr still says pending.
    await backdate(attemptId, 66);
    await reconcileNow(apiKey, paymentId, attemptId, 'EXPIRED');

    // The customer pays anyway: Telr has no expiry of its own.
    telr.setStatus(attemptId, 3);
    await reconcileNow(apiKey, paymentId, attemptId, 'SUCCEEDED');
  });

  it('refunds through the Remote API against the transaction ref from the advice', async () => {
    const { apiKey, paymentId, attemptId } = await telrPayment();
    // Random: the test database keeps handled advices (and their dedupe keys) between runs.
    const transactionRef = String(randomInt(1e11, 1e12));
    telr.setStatus(attemptId, 3);
    await advise(
      signedTelrAdvice(ADVICE_SECRET, {
        tran_store: '15996',
        tran_cartid: attemptId,
        tran_ref: transactionRef,
      }),
    ).expect(200);

    const refund = await http()
      .post(`/v1/payments/${paymentId}/refunds`)
      .set('x-api-key', apiKey)
      .set('idempotency-key', randomUUID())
      .send({ amount: 2500 })
      .expect(201);

    expect(refund.body).toMatchObject({
      status: 'SUCCEEDED',
      payment: { status: 'PARTIALLY_REFUNDED', refundedAmount: 2500 },
    });
    expect(telr.refunds.at(-1)).toContain(
      '<key>e2e-telr-remote-key</key><tran><type>refund</type><class>ecom</class>' +
        `<currency>EGP</currency><amount>25.00</amount><ref>${transactionRef}</ref><test>1</test>`,
    );
  });

  it('refuses new credentials of another store once the connection has payments', async () => {
    const { clientAppId, connectionIds } = await telrPayment();
    const path = `/v1/admin/client-apps/${clientAppId}/gateway-connections/${connectionIds[0]}`;

    const moved = await admin(http().patch(path))
      .send({
        credentials: { ...TELR_CONNECTION.credentials, storeId: '20001' },
      })
      .expect(409);
    expect(moved.body.error.code).toBe('GATEWAY_ACCOUNT_CHANGE_NOT_ALLOWED');

    // A new key for the same store (rotation) is fine.
    await admin(http().patch(path))
      .send({
        credentials: { ...TELR_CONNECTION.credentials, authKey: 'rotated' },
      })
      .expect(200);
  });

  it('kill switch: new payments skip Telr, old ones keep using it, every change is audited', async () => {
    const old = await telrPayment([
      TELR_CONNECTION,
      { provider: 'fake', mode: 'test', priority: 20, credentials: {} },
    ]);
    const routing = () =>
      admin(
        http().get(
          `/v1/admin/client-apps/${old.clientAppId}/routing?mode=test&currency=EGP`,
        ),
      ).expect(200);
    expect((await routing()).body.connections[0].provider).toBe('telr');

    // A deployment-wide change must name a person.
    await http()
      .put('/v1/admin/providers/telr/status')
      .set('x-admin-key', TEST_ADMIN_KEY)
      .send({ enabled: false })
      .expect(400);
    const off = await admin(http().put('/v1/admin/providers/telr/status'))
      .send({ enabled: false, reason: 'Telr outage' })
      .expect(200);
    expect(off.body).toMatchObject({ isEnabled: false, reason: 'Telr outage' });

    try {
      const providers = await admin(http().get('/v1/admin/providers')).expect(
        200,
      );
      expect(
        providers.body.items.find((p: { name: string }) => p.name === 'telr'),
      ).toMatchObject({ isEnabled: false, disabledReason: 'Telr outage' });
      expect((await routing()).body.connections[0].provider).toBe('fake');

      // New payments go to the next connection; asking for Telr fails fast.
      const next = await postPayment(app, old.apiKey, paymentBody()).expect(
        201,
      );
      expect(next.body.payment.attempts[0].provider).toBe('fake');
      const named = await postPayment(
        app,
        old.apiKey,
        paymentBody({ provider: 'telr' }),
      );
      expect(named.body.error.code).toBe('PROVIDER_NOT_AVAILABLE');

      // The old Telr payment still settles with Telr.
      telr.setStatus(old.attemptId, 3);
      await http().get(`/v1/checkout/return/${old.attemptId}`).expect(303);
      expect((await paymentOf(old.apiKey, old.paymentId)).status).toBe(
        'SUCCEEDED',
      );
    } finally {
      await admin(http().put('/v1/admin/providers/telr/status'))
        .send({ enabled: true })
        .expect(200);
    }
    expect((await routing()).body.connections[0].provider).toBe('telr');

    const audit = await admin(
      http().get('/v1/admin/audit-logs?entityId=telr'),
    ).expect(200);
    expect(
      audit.body.items.map((entry: { action: string }) => entry.action),
    ).toEqual(
      expect.arrayContaining(['provider.disabled', 'provider.enabled']),
    );
  });
});
