import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './utils/create-test-app.js';
import { FakeKashier, signedKashierWebhook } from './utils/fake-kashier.js';
import { createPayingApp, paymentBody, postPayment } from './utils/payments.js';

const PAYMENT_API_KEY = 'e2e-kashier-payment-api-key';
const KASHIER_CONNECTION = {
  provider: 'kashier',
  mode: 'test',
  credentials: {
    secretKey: 'e2e-kashier-secret',
    apiKey: PAYMENT_API_KEY,
    merchantId: 'MID-1-1',
  },
};

describe('inbound Kashier webhooks', () => {
  let app: NestExpressApplication;
  const kashier = new FakeKashier();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp({
      configure: (builder) =>
        builder
          .overrideProvider(HttpClient)
          .useValue(new HttpClient(kashier.fetch, () => Promise.resolve())),
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    kashier.down = false;
  });

  /** A client app with a Kashier connection and one pending Kashier payment. */
  async function pendingKashierPayment() {
    const { apiKey, connectionIds } = await createPayingApp(app, [
      KASHIER_CONNECTION,
    ]);
    const created = await postPayment(app, apiKey, paymentBody()).expect(201);
    const attemptId = created.body.payment.attempts[0].id as string;
    return {
      apiKey,
      connectionId: connectionIds[0] as string,
      paymentId: created.body.paymentId as string,
      attemptId,
    };
  }

  function deliver(
    connectionId: string,
    webhook: { body: string; signature: string },
  ) {
    return http()
      .post(`/v1/webhooks/kashier/${connectionId}`)
      .set('content-type', 'application/json')
      .set('x-kashier-signature', webhook.signature)
      .send(webhook.body);
  }

  const statusOf = async (apiKey: string, paymentId: string) =>
    (
      await http()
        .get(`/v1/payments/${paymentId}`)
        .set('x-api-key', apiKey)
        .expect(200)
    ).body.status as string;

  it('confirms with Kashier, then marks the payment SUCCEEDED (200, empty body)', async () => {
    const { apiKey, connectionId, paymentId, attemptId } =
      await pendingKashierPayment();
    kashier.setStatus(attemptId, 'PAID');

    const response = await deliver(
      connectionId,
      signedKashierWebhook(PAYMENT_API_KEY, { orderReference: attemptId }),
    ).expect(200);

    expect(response.text).toBe('');
    expect(await statusOf(apiKey, paymentId)).toBe('SUCCEEDED');
    const stored = await app
      .get(PrismaService)
      .providerWebhookEvent.findFirstOrThrow({ where: { attemptId } });
    expect(stored).toMatchObject({
      status: 'PROCESSED',
      signatureValid: true,
      paymentId,
    });
  });

  it('answers 409 to the same event a second time', async () => {
    const { connectionId, attemptId } = await pendingKashierPayment();
    kashier.setStatus(attemptId, 'PAID');
    const webhook = signedKashierWebhook(PAYMENT_API_KEY, {
      orderReference: attemptId,
    });

    await deliver(connectionId, webhook).expect(200);
    const duplicate = await deliver(connectionId, webhook).expect(409);

    expect(duplicate.body.error.code).toBe('WEBHOOK_ALREADY_PROCESSED');
  });

  it('rejects a bad signature (401), stores the attempt, and changes nothing', async () => {
    const { apiKey, connectionId, paymentId, attemptId } =
      await pendingKashierPayment();
    kashier.setStatus(attemptId, 'PAID');
    const webhook = signedKashierWebhook('not-the-right-key', {
      orderReference: attemptId,
    });

    const response = await deliver(connectionId, webhook).expect(401);

    expect(response.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    expect(await statusOf(apiKey, paymentId)).toBe('PENDING');
    const rejected = await app
      .get(PrismaService)
      .providerWebhookEvent.findFirst({
        where: { gatewayConnectionId: connectionId, status: 'REJECTED' },
      });
    expect(rejected?.signatureValid).toBe(false);
  });

  it("never trusts the webhook alone: Kashier's API still says pending, so the payment stays pending", async () => {
    const { apiKey, connectionId, paymentId, attemptId } =
      await pendingKashierPayment();
    kashier.setStatus(attemptId, 'OPENED');

    await deliver(
      connectionId,
      signedKashierWebhook(PAYMENT_API_KEY, { orderReference: attemptId }),
    ).expect(200);

    expect(await statusOf(apiKey, paymentId)).toBe('PENDING');
  });

  it('sends the payment to review when Kashier reports a different amount', async () => {
    const { apiKey, connectionId, paymentId, attemptId } =
      await pendingKashierPayment();
    kashier.setStatus(attemptId, 'PAID', '1.00');

    await deliver(
      connectionId,
      signedKashierWebhook(PAYMENT_API_KEY, { orderReference: attemptId }),
    ).expect(200);

    expect(await statusOf(apiKey, paymentId)).toBe('REQUIRES_REVIEW');
  });

  it('marks a declined payment FAILED (outcome from data.status, confirmed by the API)', async () => {
    const { apiKey, connectionId, paymentId, attemptId } =
      await pendingKashierPayment();
    kashier.setStatus(attemptId, 'FAILED');

    await deliver(
      connectionId,
      signedKashierWebhook(PAYMENT_API_KEY, {
        orderReference: attemptId,
        status: 'FAILURE',
      }),
    ).expect(200);

    expect(await statusOf(apiKey, paymentId)).toBe('FAILED');
  });

  it('answers 503 when Kashier cannot be reached, then processes the retry', async () => {
    const { apiKey, connectionId, paymentId, attemptId } =
      await pendingKashierPayment();
    kashier.setStatus(attemptId, 'PAID');
    const webhook = signedKashierWebhook(PAYMENT_API_KEY, {
      orderReference: attemptId,
    });

    kashier.down = true;
    const failed = await deliver(connectionId, webhook).expect(503);
    expect(failed.body.error.code).toBe('WEBHOOK_CONFIRMATION_FAILED');
    expect(await statusOf(apiKey, paymentId)).toBe('PENDING');

    kashier.down = false;
    await deliver(connectionId, webhook).expect(200);
    expect(await statusOf(apiKey, paymentId)).toBe('SUCCEEDED');
  });

  it('acknowledges but ignores an unknown order, and a payment of another connection', async () => {
    const first = await pendingKashierPayment();
    const second = await pendingKashierPayment();
    kashier.setStatus(second.attemptId, 'PAID');

    await deliver(
      first.connectionId,
      signedKashierWebhook(PAYMENT_API_KEY, {
        orderReference: `unknown-${randomUUID()}`,
      }),
    ).expect(200);
    // Valid signature for the first connection, but the attempt belongs to the second one.
    await deliver(
      first.connectionId,
      signedKashierWebhook(PAYMENT_API_KEY, {
        orderReference: second.attemptId,
      }),
    ).expect(200);

    expect(await statusOf(second.apiKey, second.paymentId)).toBe('PENDING');
  });

  it('answers 404 for an unknown connection or a provider mismatch', async () => {
    const { connectionId, attemptId } = await pendingKashierPayment();
    const webhook = signedKashierWebhook(PAYMENT_API_KEY, {
      orderReference: attemptId,
    });

    await deliver(randomUUID(), webhook).expect(404);
    await http()
      .post(`/v1/webhooks/fake/${connectionId}`)
      .set('content-type', 'application/json')
      .send(webhook.body)
      .expect(404);
  });
});
