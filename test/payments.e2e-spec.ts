import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTestConnection, TEST_ADMIN_KEY } from './utils/admin.js';
import {
  createPayingApp,
  fakeSessionId,
  payAtFakeGateway,
  paymentBody,
  postPayment,
  RETURN_ORIGIN,
} from './utils/payments.js';

describe('payments API', () => {
  let app: NestExpressApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const getPayment = (apiKey: string, id: string) =>
    http().get(`/v1/payments/${id}`).set('x-api-key', apiKey);

  describe('create and pay (happy path)', () => {
    it('creates a pending payment with a checkout, pays it, and lands on the return URL', async () => {
      const { apiKey } = await createPayingApp(app);

      const created = await postPayment(app, apiKey, paymentBody()).expect(201);
      expect(created.body).toMatchObject({
        status: 'PENDING',
        checkoutUrl: expect.stringContaining(
          '/v1/testing/fake-gateway/sessions/fake_sess_',
        ),
        payment: {
          amount: 10000,
          currency: 'EGP',
          mode: 'test',
          refundableAmount: 0,
        },
      });
      const paymentId = created.body.paymentId as string;

      const returned = await payAtFakeGateway(app, created.body.payment);
      expect(returned.status).toBe(303);
      const location = new URL(returned.headers['location'] as string);
      expect(location.origin).toBe(RETURN_ORIGIN);
      expect(location.searchParams.get('paymentId')).toBe(paymentId);
      expect(location.searchParams.get('status')).toBe('SUCCEEDED');
      expect(location.searchParams.get('x')).toBe('1'); // the app's own query is kept

      const payment = await getPayment(apiKey, paymentId).expect(200);
      expect(payment.body).toMatchObject({
        status: 'SUCCEEDED',
        checkoutUrl: null,
        refundableAmount: 10000,
      });

      const outbox = await app
        .get(PrismaService)
        .outboxEvent.findMany({ where: { aggregateId: paymentId } });
      expect(outbox.map((row) => row.eventType).sort()).toEqual([
        'payment.created',
        'payment.succeeded',
      ]);
    });

    it("finds a payment by the app's own order id", async () => {
      const { apiKey } = await createPayingApp(app);
      const body = paymentBody();
      const created = await postPayment(app, apiKey, body).expect(201);

      const found = await http()
        .get('/v1/payments')
        .query({ externalOrderId: body.externalOrderId })
        .set('x-api-key', apiKey)
        .expect(200);

      expect(found.body.id).toBe(created.body.paymentId);
    });

    it('goes to REQUIRES_REVIEW when the gateway reports a different paid amount', async () => {
      const { apiKey } = await createPayingApp(app);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);

      const returned = await payAtFakeGateway(
        app,
        created.body.payment,
        'success',
        5000,
      );

      expect(
        new URL(returned.headers['location'] as string).searchParams.get(
          'status',
        ),
      ).toBe('REQUIRES_REVIEW');
      const payment = await getPayment(apiKey, created.body.paymentId).expect(
        200,
      );
      expect(payment.body.reviewReason).toMatch(/^AMOUNT_MISMATCH/);
    });
  });

  describe('idempotency (spec 8.4)', () => {
    it('returns the stored response for the same key and body', async () => {
      const { apiKey } = await createPayingApp(app);
      const key = randomUUID();
      const body = paymentBody();

      const first = await postPayment(app, apiKey, body, key).expect(201);
      const second = await postPayment(app, apiKey, body, key).expect(201);

      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
    });

    it('refuses the same key with a different body (422)', async () => {
      const { apiKey } = await createPayingApp(app);
      const key = randomUUID();
      await postPayment(app, apiKey, paymentBody(), key).expect(201);

      const reused = await postPayment(
        app,
        apiKey,
        paymentBody({ amount: 999 }),
        key,
      ).expect(422);

      expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('requires the Idempotency-Key header (400)', async () => {
      const { apiKey } = await createPayingApp(app);

      const missing = await postPayment(
        app,
        apiKey,
        paymentBody(),
        null,
      ).expect(400);

      expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('frees the key after a validation error, so the client can fix and retry with it', async () => {
      const { apiKey } = await createPayingApp(app);
      const key = randomUUID();

      await postPayment(app, apiKey, paymentBody({ amount: -1 }), key).expect(
        400,
      );
      await postPayment(app, apiKey, paymentBody(), key).expect(201);
    });

    it('keeps keys of different client apps apart', async () => {
      const first = await createPayingApp(app);
      const second = await createPayingApp(app);
      const key = randomUUID();

      await postPayment(app, first.apiKey, paymentBody(), key).expect(201);
      await postPayment(app, second.apiKey, paymentBody(), key).expect(201);
    });
  });

  describe('validation and rules', () => {
    it('allows one payment per order of an app (409)', async () => {
      const { apiKey } = await createPayingApp(app);
      const body = paymentBody();
      await postPayment(app, apiKey, body).expect(201);

      const duplicate = await postPayment(app, apiKey, body).expect(409);

      expect(duplicate.body.error.code).toBe('DUPLICATE_EXTERNAL_ORDER_ID');
    });

    it('rejects a returnUrl outside the allowlist (no open redirect)', async () => {
      const { apiKey } = await createPayingApp(app);

      for (const returnUrl of [
        'https://evil.example.com/steal',
        'https://shop.example.com.evil.com/x',
        'http://shop.example.com/x',
      ]) {
        const response = await postPayment(
          app,
          apiKey,
          paymentBody({ returnUrl }),
        ).expect(422);
        expect(response.body.error.code).toBe('RETURN_URL_NOT_ALLOWED');
      }
    });

    it('explains when no gateway can take the payment', async () => {
      const { apiKey } = await createPayingApp(app);

      const currency = await postPayment(
        app,
        apiKey,
        paymentBody({ currency: 'JPY' }),
      ).expect(422);
      expect(currency.body.error.code).toBe('NO_GATEWAY_AVAILABLE');

      const provider = await postPayment(
        app,
        apiKey,
        paymentBody({ provider: 'kashier' }),
      ).expect(422);
      expect(provider.body.error.code).toBe('PROVIDER_NOT_AVAILABLE');
    });

    it('rejects unknown fields and a non-integer amount', async () => {
      const { apiKey } = await createPayingApp(app);

      await postPayment(app, apiKey, paymentBody({ amount: 10.5 })).expect(400);
      const extra = await postPayment(
        app,
        apiKey,
        paymentBody({ secret: 'x' }),
      ).expect(400);
      expect(extra.body.error.details[0].field).toBe('secret');
    });
  });

  describe('failure, retry and cancel', () => {
    it('fails on a declined payment, retries with a new attempt, then cancels', async () => {
      const { apiKey } = await createPayingApp(app);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);
      const paymentId = created.body.paymentId as string;

      const returned = await payAtFakeGateway(
        app,
        created.body.payment,
        'failure',
      );
      expect(
        new URL(returned.headers['location'] as string).searchParams.get(
          'status',
        ),
      ).toBe('FAILED');

      const retried = await http()
        .post(`/v1/payments/${paymentId}/retry`)
        .set('x-api-key', apiKey)
        .send({})
        .expect(200);
      expect(retried.body).toMatchObject({ id: paymentId, status: 'PENDING' });
      expect(retried.body.attempts).toHaveLength(2);
      expect(retried.body.checkoutUrl).not.toBe(created.body.checkoutUrl);

      const tooEarly = await http()
        .post(`/v1/payments/${paymentId}/retry`)
        .set('x-api-key', apiKey)
        .send({})
        .expect(409);
      expect(tooEarly.body.error.code).toBe('PAYMENT_NOT_RETRYABLE');

      const cancelled = await http()
        .post(`/v1/payments/${paymentId}/cancel`)
        .set('x-api-key', apiKey)
        .expect(200);
      expect(cancelled.body.status).toBe('CANCELLED');

      await http()
        .post(`/v1/payments/${paymentId}/cancel`)
        .set('x-api-key', apiKey)
        .expect(409);
    });

    it('sends a payment made after cancel to review', async () => {
      const { apiKey } = await createPayingApp(app);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);
      await http()
        .post(`/v1/payments/${created.body.paymentId}/cancel`)
        .set('x-api-key', apiKey)
        .expect(200);

      const sessionId = fakeSessionId(created.body.checkoutUrl);
      await http()
        .post(`/v1/testing/fake-gateway/sessions/${sessionId}/complete`)
        .send({ outcome: 'success' })
        .expect(200);
      const returned = await http().get(
        `/v1/checkout/return/${created.body.payment.attempts[0].id}`,
      );

      expect(
        new URL(returned.headers['location'] as string).searchParams.get(
          'status',
        ),
      ).toBe('REQUIRES_REVIEW');
    });
  });

  describe('fallback between connections', () => {
    it('falls back to the next connection when the first gateway is down, keeping both attempts', async () => {
      const { apiKey } = await createPayingApp(app, [
        {
          provider: 'fake',
          mode: 'test',
          credentials: { behaviour: 'unavailable' },
          priority: 1,
        },
        {
          provider: 'fake',
          mode: 'test',
          credentials: {},
          priority: 2,
          isFallback: true,
        },
      ]);

      const created = await postPayment(app, apiKey, paymentBody()).expect(201);

      expect(created.body.status).toBe('PENDING');
      expect(
        created.body.payment.attempts.map((a: { status: string }) => a.status),
      ).toEqual(['FAILED', 'PENDING']);
      expect(created.body.payment.attempts[0].failureCode).toBe(
        'PROVIDER_UNAVAILABLE',
      );
    });

    it('answers 502 with the paymentId when every gateway is down, replays it, and can retry later', async () => {
      const { apiKey, clientAppId } = await createPayingApp(app, [
        {
          provider: 'fake',
          mode: 'test',
          credentials: { behaviour: 'unavailable' },
        },
      ]);
      const key = randomUUID();
      const body = paymentBody();

      const failed = await postPayment(app, apiKey, body, key).expect(502);
      expect(failed.body.error.code).toBe('PROVIDER_UNAVAILABLE');
      const paymentId = failed.body.error.details.find(
        (detail: { field: string }) => detail.field === 'paymentId',
      ).message as string;

      // Same key again: the same 502, not a second payment.
      const replay = await postPayment(app, apiKey, body, key).expect(502);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.error.details).toEqual(failed.body.error.details);

      const saved = await getPayment(apiKey, paymentId).expect(200);
      expect(saved.body.status).toBe('CREATED');

      await createTestConnection(app, clientAppId, {
        provider: 'fake',
        mode: 'test',
        credentials: {},
        priority: 1,
      });
      const retried = await http()
        .post(`/v1/payments/${paymentId}/retry`)
        .set('x-api-key', apiKey)
        .send({})
        .expect(200);
      expect(retried.body.status).toBe('PENDING');
    });
  });

  describe('tenant isolation (spec 8.2)', () => {
    it("app B cannot read, find, retry or cancel app A's payment", async () => {
      const appA = await createPayingApp(app);
      const appB = await createPayingApp(app);
      const body = paymentBody();
      const created = await postPayment(app, appA.apiKey, body).expect(201);
      const paymentId = created.body.paymentId as string;

      const read = await getPayment(appB.apiKey, paymentId).expect(404);
      expect(read.body.error.code).toBe('PAYMENT_NOT_FOUND');
      await http()
        .get('/v1/payments')
        .query({ externalOrderId: body.externalOrderId })
        .set('x-api-key', appB.apiKey)
        .expect(404);
      await http()
        .post(`/v1/payments/${paymentId}/retry`)
        .set('x-api-key', appB.apiKey)
        .send({})
        .expect(404);
      await http()
        .post(`/v1/payments/${paymentId}/cancel`)
        .set('x-api-key', appB.apiKey)
        .expect(404);

      // Untouched for its owner.
      expect(
        (await getPayment(appA.apiKey, paymentId).expect(200)).body.status,
      ).toBe('PENDING');
    });

    it('a live key does not see test payments of the same app', async () => {
      const appA = await createPayingApp(app);
      const created = await postPayment(app, appA.apiKey, paymentBody()).expect(
        201,
      );
      const live = await http()
        .post(`/v1/admin/client-apps/${appA.clientAppId}/api-keys`)
        .set('x-admin-key', TEST_ADMIN_KEY)
        .send({ mode: 'live' })
        .expect(201);

      await getPayment(live.body.key, created.body.paymentId).expect(404);
    });
  });

  describe('marketplace payee', () => {
    it('needs a connection with connected accounts for a payee with a gateway account', async () => {
      const plain = await createPayingApp(app);
      const rejected = await postPayment(
        app,
        plain.apiKey,
        paymentBody({
          payee: { reference: 'salon_17', providerAccountRef: 'MID-452-644' },
        }),
      ).expect(422);
      expect(rejected.body.error.code).toBe('CONNECTED_ACCOUNTS_NOT_SUPPORTED');

      const marketplace = await createPayingApp(app, [
        {
          provider: 'fake',
          mode: 'test',
          credentials: {},
          supportsConnectedAccounts: true,
        },
      ]);
      const created = await postPayment(
        app,
        marketplace.apiKey,
        paymentBody({
          payee: { reference: 'salon_17', providerAccountRef: 'MID-452-644' },
        }),
      ).expect(201);
      expect(created.body.payment.payee).toEqual({
        reference: 'salon_17',
        providerAccountRef: 'MID-452-644',
      });

      // A payee without a gateway account works anywhere.
      await postPayment(
        app,
        plain.apiKey,
        paymentBody({ payee: { reference: 'salon_3' } }),
      ).expect(201);
    });
  });

  describe('checkout return and fake checkout page', () => {
    it('serves the fake checkout page, and its pay link redirects to our return page', async () => {
      const { apiKey } = await createPayingApp(app);
      const created = await postPayment(app, apiKey, paymentBody()).expect(201);
      const sessionPath = new URL(created.body.checkoutUrl as string).pathname;

      const page = await http().get(sessionPath).expect(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.text).toContain('100.00 EGP');

      const paid = await http()
        .get(`${sessionPath}/pay`)
        .query({ outcome: 'success' })
        .expect(303);
      expect(paid.headers['location']).toContain(
        `/v1/checkout/return/${created.body.payment.attempts[0].id}`,
      );
    });

    it('answers 404 for an unknown checkout', async () => {
      await http().get(`/v1/checkout/return/${randomUUID()}`).expect(404);
    });
  });
});
