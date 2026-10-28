import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestClientApp, TEST_ADMIN_KEY } from './utils/admin.js';
import { createTestApp } from './utils/create-test-app.js';
import { FakeKashier } from './utils/fake-kashier.js';
import {
  createPayingApp,
  payAtFakeGateway,
  paymentBody,
  postPayment,
} from './utils/payments.js';

const KASHIER_CONNECTION = {
  provider: 'kashier',
  mode: 'test',
  credentials: {
    secretKey: 'e2e-kashier-secret',
    apiKey: 'e2e-kashier-payment-api-key',
    merchantId: 'MID-1-1',
  },
};

describe('refunds and admin payments', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const kashier = new FakeKashier();
  const http = () => request(app.getHttpServer());
  const admin = (req: request.Test) => req.set('x-admin-key', TEST_ADMIN_KEY);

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

  /** A client app with one fake connection (refund behaviour optional) and one paid payment of 100.00 EGP. */
  async function paidPayment(refunds?: string) {
    const credentials = refunds ? { refunds } : {};
    const { apiKey, clientAppId } = await createPayingApp(app, [
      { provider: 'fake', mode: 'test', credentials },
    ]);
    const created = await postPayment(app, apiKey, paymentBody()).expect(201);
    await payAtFakeGateway(app, created.body.payment);
    return { apiKey, clientAppId, paymentId: created.body.paymentId as string };
  }

  function refund(
    apiKey: string,
    paymentId: string,
    body: Record<string, unknown> = {},
    idempotencyKey: string | null = randomUUID(),
  ) {
    const req = http()
      .post(`/v1/payments/${paymentId}/refunds`)
      .set('x-api-key', apiKey);
    if (idempotencyKey) req.set('idempotency-key', idempotencyKey);
    return req.send(body);
  }

  const getPayment = async (apiKey: string, paymentId: string) =>
    (
      await http()
        .get(`/v1/payments/${paymentId}`)
        .set('x-api-key', apiKey)
        .expect(200)
    ).body as {
      status: string;
      refundedAmount: number;
      refundableAmount: number;
      refunds: Array<{ id: string; status: string }>;
    };

  const eventTypes = async (paymentId: string) =>
    (
      await prisma.outboxEvent.findMany({
        where: { aggregateId: paymentId },
        orderBy: { createdAt: 'asc' },
      })
    ).map((event) => event.eventType);

  describe('client refunds (fake gateway)', () => {
    it('refunds in part, then the rest, and tells the client app each time', async () => {
      const { apiKey, paymentId } = await paidPayment();

      const partial = await refund(apiKey, paymentId, {
        amount: 2500,
        reason: 'One item returned',
      }).expect(201);
      expect(partial.body).toMatchObject({
        status: 'SUCCEEDED',
        refund: {
          amount: 2500,
          currency: 'EGP',
          status: 'SUCCEEDED',
          reason: 'One item returned',
        },
        payment: {
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 2500,
          refundableAmount: 7500,
        },
      });

      // No amount: everything still refundable.
      const rest = await refund(apiKey, paymentId).expect(201);
      expect(rest.body).toMatchObject({
        status: 'SUCCEEDED',
        refund: { amount: 7500 },
        payment: {
          status: 'REFUNDED',
          refundedAmount: 10000,
          refundableAmount: 0,
        },
      });

      const one = await http()
        .get(`/v1/payments/${paymentId}/refunds/${partial.body.refundId}`)
        .set('x-api-key', apiKey)
        .expect(200);
      expect(one.body).toMatchObject({ amount: 2500, status: 'SUCCEEDED' });

      const events = await eventTypes(paymentId);
      expect(events.filter((type) => type === 'payment.refunded')).toHaveLength(
        2,
      );

      const again = await refund(apiKey, paymentId, { amount: 1 }).expect(409);
      expect(again.body.error.code).toBe('PAYMENT_NOT_REFUNDABLE');
    });

    it('never refunds more than is left', async () => {
      const { apiKey, paymentId } = await paidPayment();
      await refund(apiKey, paymentId, { amount: 6000 }).expect(201);

      const tooMuch = await refund(apiKey, paymentId, {
        amount: 4001,
      }).expect(422);

      expect(tooMuch.body.error.code).toBe('REFUND_EXCEEDS_REFUNDABLE');
      expect((await getPayment(apiKey, paymentId)).refundedAmount).toBe(6000);
    });

    it('never lets refunds made at the same time add up to more than was paid', async () => {
      const { apiKey, paymentId } = await paidPayment();

      const answers = await Promise.all(
        [1, 2, 3].map(() => refund(apiKey, paymentId, { amount: 6000 })),
      );

      const created = answers.filter((answer) => answer.status === 201);
      expect(created).toHaveLength(1);
      for (const answer of answers.filter((a) => a.status !== 201)) {
        expect([
          'REFUND_EXCEEDS_REFUNDABLE',
          'CONCURRENT_MODIFICATION',
        ]).toContain(answer.body.error.code);
      }
      const payment = await getPayment(apiKey, paymentId);
      expect(payment.refundedAmount).toBe(6000);
      expect(payment.refunds).toHaveLength(1);
    });

    it.each([
      ['zero', { amount: 0 }],
      ['a negative amount', { amount: -5 }],
      ['a decimal amount', { amount: 10.5 }],
      ['an unknown field', { amount: 100, currency: 'USD' }],
    ])('rejects %s with 400', async (_label, body) => {
      const { apiKey, paymentId } = await paidPayment();

      const response = await refund(apiKey, paymentId, body).expect(400);

      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('refuses a payment that is not paid yet', async () => {
      const { apiKey } = await createPayingApp(app);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);

      const response = await refund(apiKey, created.body.paymentId, {
        amount: 100,
      }).expect(409);

      expect(response.body.error.code).toBe('PAYMENT_NOT_REFUNDABLE');
    });

    it('needs an Idempotency-Key, and replays the first answer for the same key', async () => {
      const { apiKey, paymentId } = await paidPayment();
      const missing = await refund(apiKey, paymentId, { amount: 100 }, null);
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

      const key = randomUUID();
      const first = await refund(
        apiKey,
        paymentId,
        { amount: 100 },
        key,
      ).expect(201);
      const replay = await refund(
        apiKey,
        paymentId,
        { amount: 100 },
        key,
      ).expect(201);

      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.refundId).toBe(first.body.refundId);
      expect((await getPayment(apiKey, paymentId)).refundedAmount).toBe(100);
    });

    it("hides other apps' payments and unknown refunds", async () => {
      const { apiKey, paymentId } = await paidPayment();
      const other = await createTestClientApp(app);

      const foreign = await refund(other.apiKey, paymentId, {
        amount: 100,
      }).expect(404);
      expect(foreign.body.error.code).toBe('PAYMENT_NOT_FOUND');

      const unknown = await http()
        .get(`/v1/payments/${paymentId}/refunds/${randomUUID()}`)
        .set('x-api-key', apiKey)
        .expect(404);
      expect(unknown.body.error.code).toBe('REFUND_NOT_FOUND');
    });

    it('records a declined refund as FAILED and frees the amount again', async () => {
      const { apiKey, paymentId } = await paidPayment('decline');

      const declined = await refund(apiKey, paymentId).expect(201);

      expect(declined.body).toMatchObject({
        status: 'FAILED',
        refund: {
          status: 'FAILED',
          failureMessage: 'Fake gateway declined the refund (configured)',
        },
        payment: { status: 'SUCCEEDED', refundableAmount: 10000 },
      });
      expect(await eventTypes(paymentId)).toContain('payment.refund_failed');
    });
  });

  describe('refunds the gateway did not confirm', () => {
    it('keeps a pending refund reserved until an admin confirms it', async () => {
      const { apiKey, clientAppId, paymentId } = await paidPayment('pending');

      const pending = await refund(apiKey, paymentId).expect(201);
      expect(pending.body).toMatchObject({
        status: 'PENDING',
        payment: { status: 'SUCCEEDED', refundableAmount: 0 },
      });
      const refundId = pending.body.refundId as string;

      const waiting = await admin(
        http().get(
          `/v1/admin/payments?clientAppId=${clientAppId}&hasPendingRefund=true`,
        ),
      ).expect(200);
      expect(waiting.body.items.map((p: { id: string }) => p.id)).toEqual([
        paymentId,
      ]);
      expect(waiting.body.items[0].refunds[0].providerRefundId).toMatch(
        /^fake_refund_/,
      );

      // The gateway already gave a reference, so none has to be typed in.
      const resolved = await admin(
        http()
          .post(`/v1/admin/payments/${paymentId}/refunds/${refundId}/resolve`)
          .set('x-admin-actor', 'rafa'),
      )
        .send({ outcome: 'SUCCEEDED', note: 'Refunded in the dashboard' })
        .expect(200);
      expect(resolved.body).toMatchObject({
        status: 'REFUNDED',
        refunds: [{ id: refundId, status: 'SUCCEEDED' }],
      });
      expect(await eventTypes(paymentId)).toContain('payment.refunded');

      const twice = await admin(
        http().post(
          `/v1/admin/payments/${paymentId}/refunds/${refundId}/resolve`,
        ),
      )
        .send({ outcome: 'FAILED', note: 'second try' })
        .expect(409);
      expect(twice.body.error.code).toBe('REFUND_NOT_PENDING');

      const audit = await admin(
        http().get(`/v1/admin/audit-logs?entityId=${refundId}`),
      ).expect(200);
      expect(audit.body.items).toEqual([
        expect.objectContaining({
          actor: 'admin:rafa',
          action: 'refund.resolved',
          entityType: 'refund',
        }),
      ]);
    });

    it('keeps a refund PENDING when the gateway does not answer, and lets an admin fail it', async () => {
      const { apiKey, paymentId } = await paidPayment('unavailable');

      const unknown = await refund(apiKey, paymentId, { amount: 4000 }).expect(
        201,
      );
      expect(unknown.body).toMatchObject({
        status: 'PENDING',
        payment: { refundableAmount: 6000 },
      });
      const path = `/v1/admin/payments/${paymentId}/refunds/${unknown.body.refundId}/resolve`;

      const noReference = await admin(http().post(path))
        .send({ outcome: 'SUCCEEDED', note: 'Seen at the gateway' })
        .expect(422);
      expect(noReference.body.error.code).toBe(
        'GATEWAY_REFUND_REFERENCE_REQUIRED',
      );

      const failed = await admin(http().post(path))
        .send({ outcome: 'FAILED', note: 'Not in the gateway dashboard' })
        .expect(200);
      expect(failed.body).toMatchObject({
        status: 'SUCCEEDED',
        refundableAmount: 10000,
        refunds: [
          {
            status: 'FAILED',
            failureCode: 'RESOLVED_BY_ADMIN',
            failureMessage: 'Not in the gateway dashboard',
          },
        ],
      });
    });
  });

  describe('Kashier refunds (fake Kashier API, real adapter)', () => {
    async function paidKashierPayment() {
      const { apiKey } = await createPayingApp(app, [KASHIER_CONNECTION]);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);
      const attemptId = created.body.payment.attempts[0].id as string;
      kashier.setStatus(attemptId, 'PAID');
      // The customer comes back: the return page asks Kashier and saves the order id.
      await http().get(`/v1/checkout/return/${attemptId}`).expect(303);
      const [, session] = kashier.sessionFor(attemptId);
      return {
        apiKey,
        paymentId: created.body.paymentId as string,
        orderId: session.orderId,
      };
    }

    beforeEach(() => {
      kashier.refundAnswer = { status: 'SUCCESS' };
    });

    it('sends the documented refund to Kashier with the Kashier order id', async () => {
      const { apiKey, paymentId, orderId } = await paidKashierPayment();

      const response = await refund(apiKey, paymentId, {
        amount: 2500,
        reason: 'One item returned',
      }).expect(201);

      expect(response.body).toMatchObject({
        status: 'SUCCEEDED',
        payment: { status: 'PARTIALLY_REFUNDED', refundedAmount: 2500 },
      });
      const sent = kashier.refunds.find((call) => call.orderId === orderId);
      expect(sent?.body).toEqual({
        apiOperation: 'REFUND',
        reason: 'One item returned',
        transaction: { amount: 25 },
      });
      expect(sent?.headers['authorization']).toBe('e2e-kashier-secret');

      const detail = await admin(
        http().get(`/v1/admin/payments/${paymentId}`),
      ).expect(200);
      expect(detail.body.attempts[0].providerOrderId).toBe(orderId);
      expect(detail.body.refunds[0].providerRefundId).toMatch(/^TX-/);
    });

    it('records a refund Kashier refuses as FAILED with its message', async () => {
      const { apiKey, paymentId } = await paidKashierPayment();
      kashier.refundAnswer = {
        httpStatus: 400,
        message: 'Transaction already refunded',
      };

      const response = await refund(apiKey, paymentId).expect(201);

      expect(response.body.status).toBe('FAILED');
      expect(response.body.refund.failureMessage).toContain(
        'Transaction already refunded',
      );
      expect(response.body.payment.refundableAmount).toBe(10000);
    });

    it('keeps the refund PENDING when Kashier fails with a 5xx (outcome unknown)', async () => {
      const { apiKey, paymentId } = await paidKashierPayment();
      kashier.refundAnswer = { httpStatus: 502 };

      const response = await refund(apiKey, paymentId).expect(201);

      expect(response.body.status).toBe('PENDING');
      expect(response.body.payment.refundableAmount).toBe(0);
    });

    it('keeps the refund PENDING while Kashier reports it pending', async () => {
      const { apiKey, paymentId } = await paidKashierPayment();
      kashier.refundAnswer = { status: 'PENDING' };

      const response = await refund(apiKey, paymentId, {
        amount: 1000,
      }).expect(201);

      expect(response.body.status).toBe('PENDING');
    });
  });

  describe('admin payments', () => {
    async function paymentInReview() {
      const { apiKey, clientAppId } = await createPayingApp(app);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);
      // The fake customer pays only half: the amount check sends it to review.
      await payAtFakeGateway(app, created.body.payment, 'success', 5000);
      return {
        apiKey,
        clientAppId,
        paymentId: created.body.paymentId as string,
      };
    }

    const resolve = (paymentId: string, body: Record<string, unknown>) =>
      admin(
        http()
          .post(`/v1/admin/payments/${paymentId}/resolve-review`)
          .set('x-admin-actor', 'rafa'),
      ).send(body);

    it('lists and filters payments of every client app, with gateway references', async () => {
      const { clientAppId, paymentId } = await paymentInReview();

      const listed = await admin(
        http().get(
          `/v1/admin/payments?clientAppId=${clientAppId}&status=REQUIRES_REVIEW`,
        ),
      ).expect(200);

      expect(listed.body.total).toBe(1);
      expect(listed.body.items[0]).toMatchObject({
        id: paymentId,
        clientAppId,
        status: 'REQUIRES_REVIEW',
        reviewReason: expect.any(String),
        attempts: [
          {
            provider: 'fake',
            providerReference: expect.any(String),
            providerSessionId: expect.stringMatching(/^fake_sess_/),
          },
        ],
      });
      const other = await admin(
        http().get(
          `/v1/admin/payments?clientAppId=${clientAppId}&status=PENDING`,
        ),
      ).expect(200);
      expect(other.body.total).toBe(0);
    });

    it('resolves a review to SUCCEEDED with a note, audit logged, and tells the client app', async () => {
      const { apiKey, paymentId } = await paymentInReview();

      const resolved = await resolve(paymentId, {
        target: 'SUCCEEDED',
        note: 'Customer paid the rest in cash',
      }).expect(200);

      expect(resolved.body.status).toBe('SUCCEEDED');
      expect((await getPayment(apiKey, paymentId)).status).toBe('SUCCEEDED');
      expect(await eventTypes(paymentId)).toContain('payment.succeeded');
      const audit = await admin(
        http().get(`/v1/admin/audit-logs?entityId=${paymentId}`),
      ).expect(200);
      expect(audit.body.items).toEqual([
        expect.objectContaining({
          actor: 'admin:rafa',
          action: 'payment.review_resolved',
          before: expect.objectContaining({ status: 'REQUIRES_REVIEW' }),
          after: expect.objectContaining({
            status: 'SUCCEEDED',
            note: 'Customer paid the rest in cash',
          }),
        }),
      ]);

      const again = await resolve(paymentId, {
        target: 'CANCELLED',
        note: 'second decision',
      }).expect(409);
      expect(again.body.error.code).toBe('PAYMENT_NOT_IN_REVIEW');
    });

    it('resolves to REFUNDED only with the gateway refund reference, and records the refund', async () => {
      const { paymentId } = await paymentInReview();

      const missing = await resolve(paymentId, {
        target: 'REFUNDED',
        note: 'Refunded in the dashboard',
      }).expect(422);
      expect(missing.body.error.code).toBe('GATEWAY_REFUND_REFERENCE_REQUIRED');

      const resolved = await resolve(paymentId, {
        target: 'REFUNDED',
        note: 'Refunded in the dashboard',
        gatewayRefundReference: 'TX-123',
      }).expect(200);
      expect(resolved.body).toMatchObject({
        status: 'REFUNDED',
        refunds: [
          {
            status: 'SUCCEEDED',
            isExternal: true,
            providerRefundId: 'TX-123',
          },
        ],
      });
      expect(await eventTypes(paymentId)).toContain('payment.refunded');
    });

    it('resolves to CANCELLED', async () => {
      const { paymentId } = await paymentInReview();

      const resolved = await resolve(paymentId, {
        target: 'CANCELLED',
        note: 'Money returned by the bank',
      }).expect(200);

      expect(resolved.body.status).toBe('CANCELLED');
      expect(await eventTypes(paymentId)).toContain('payment.cancelled');
    });

    it.each([
      ['no note', { target: 'SUCCEEDED' }],
      ['a too short note', { target: 'SUCCEEDED', note: 'ok' }],
      ['an unknown target', { target: 'FAILED', note: 'not allowed' }],
    ])('rejects %s with 400', async (_label, body) => {
      const { paymentId } = await paymentInReview();

      const response = await resolve(paymentId, body).expect(400);

      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('answers 404 for an unknown payment and 401 without the admin key', async () => {
      const unknown = randomUUID();
      const missing = await admin(
        http().get(`/v1/admin/payments/${unknown}`),
      ).expect(404);
      expect(missing.body.error.code).toBe('PAYMENT_NOT_FOUND');
      await http().get('/v1/admin/payments').expect(401);
      await http()
        .post(`/v1/admin/payments/${unknown}/resolve-review`)
        .send({ target: 'SUCCEEDED', note: 'nope' })
        .expect(401);
    });
  });
});
