import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './utils/create-test-app.js';
import { FakeKashier } from './utils/fake-kashier.js';
import {
  createPayingApp,
  paymentBody,
  postPayment,
  RETURN_ORIGIN,
} from './utils/payments.js';

const SECRET_KEY = 'e2e-kashier-secret';
const PAYMENT_API_KEY = 'e2e-kashier-payment-api-key';
const KASHIER_CONNECTION = {
  provider: 'kashier',
  mode: 'test',
  credentials: {
    secretKey: SECRET_KEY,
    apiKey: PAYMENT_API_KEY,
    merchantId: 'MID-1-1',
  },
};

/**
 * Safety net for the provider-switching work (docs/payments/provider-switch-plan.md, step 1).
 * Locks today's Kashier behavior with the real adapter and a fake Kashier API, so every later
 * refactor step can prove it changed nothing for Kashier. If one of these tests fails after a
 * change, Kashier would now be called differently: fix the change, not the test.
 */
describe('Kashier flow (safety net)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const kashier = new FakeKashier();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp({
      configure: (builder) =>
        builder
          .overrideProvider(HttpClient)
          .useValue(new HttpClient(kashier.fetch, () => Promise.resolve())),
    });
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates a Kashier checkout, confirms the payment on return, and queues payment.succeeded', async () => {
    const { apiKey } = await createPayingApp(app, [KASHIER_CONNECTION]);

    const created = await postPayment(app, apiKey, paymentBody()).expect(201);
    const paymentId = created.body.paymentId as string;
    const attemptId = created.body.payment.attempts[0].id as string;
    const [sessionId] = kashier.sessionFor(attemptId);
    expect(created.body).toMatchObject({
      status: 'PENDING',
      checkoutUrl: `https://payments.kashier.io/session/${sessionId}?mode=test`,
      payment: {
        attempts: [{ id: attemptId, provider: 'kashier', status: 'PENDING' }],
      },
    });

    // The customer pays at Kashier and comes back: the return page asks Kashier, then redirects.
    kashier.setStatus(attemptId, 'PAID');
    const back = await http()
      .get(`/v1/checkout/return/${attemptId}`)
      .expect(303);
    expect(back.headers['location']).toBe(
      `${RETURN_ORIGIN}/orders/done?x=1&paymentId=${paymentId}&status=SUCCEEDED`,
    );

    const payment = await http()
      .get(`/v1/payments/${paymentId}`)
      .set('x-api-key', apiKey)
      .expect(200);
    expect(payment.body).toMatchObject({
      status: 'SUCCEEDED',
      attempts: [{ id: attemptId, provider: 'kashier', status: 'SUCCEEDED' }],
    });

    const events = await prisma.outboxEvent.findMany({
      where: { aggregateId: paymentId },
      orderBy: { createdAt: 'asc' },
    });
    expect(events.map((event) => event.eventType)).toEqual([
      'payment.created',
      'payment.succeeded',
    ]);
  });

  it('sends Kashier exactly the requests it sends today (create, status, refund)', async () => {
    const { apiKey } = await createPayingApp(app, [KASHIER_CONNECTION]);
    const firstRequest = kashier.requests.length;

    const created = await postPayment(
      app,
      apiKey,
      paymentBody({ description: 'Golden request' }),
    ).expect(201);
    const paymentId = created.body.paymentId as string;
    const attempt = created.body.payment.attempts[0] as {
      id: string;
      expiresAt: string;
    };
    kashier.setStatus(attempt.id, 'PAID');
    await http().get(`/v1/checkout/return/${attempt.id}`).expect(303);
    await http()
      .post(`/v1/payments/${paymentId}/refunds`)
      .set('x-api-key', apiKey)
      .set('idempotency-key', randomUUID())
      .send({ amount: 2500, reason: 'One item returned' })
      .expect(201);
    const [sessionId, session] = kashier.sessionFor(attempt.id);

    expect(kashier.requests.slice(firstRequest)).toEqual([
      {
        method: 'POST',
        url: 'https://test-api.kashier.io/v3/payment/sessions',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: SECRET_KEY,
          'api-key': PAYMENT_API_KEY,
        },
        body: {
          expireAt: attempt.expiresAt,
          maxFailureAttempts: 3,
          amount: '100.00',
          currency: 'EGP',
          order: attempt.id,
          merchantId: 'MID-1-1',
          merchantRedirect: `http://localhost:8086/v1/checkout/return/${attempt.id}`,
          type: 'one-time',
          display: 'en',
          customer: { email: 'customer@example.com', reference: 'cust-1' },
          allowedMethods: 'card,wallet',
          description: 'Golden request',
          // No serverWebhook: PUBLIC_BASE_URL is http in tests. kashier.provider.spec.ts covers it.
        },
      },
      {
        method: 'GET',
        url: `https://test-api.kashier.io/v3/payment/sessions/${sessionId}/payment`,
        headers: { accept: 'application/json', authorization: SECRET_KEY },
        body: undefined,
      },
      {
        method: 'PUT',
        url: `https://test-api.kashier.io/v3/payment/refund/${session.orderId}`,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: SECRET_KEY,
        },
        body: {
          apiOperation: 'REFUND',
          reason: 'One item returned',
          transaction: { amount: 25 },
        },
      },
    ]);
  });
});
