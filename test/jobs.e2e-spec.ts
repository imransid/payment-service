import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { CleanupJob } from '../src/modules/cleanup/application/cleanup.job.js';
import { ReconciliationJob } from '../src/modules/reconciliation/application/reconciliation.job.js';
import { CLOCK } from '../src/shared/domain/clock.js';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestClientApp } from './utils/admin.js';
import { createTestApp } from './utils/create-test-app.js';
import { FakeKashier } from './utils/fake-kashier.js';
import {
  createPayingApp,
  fakeSessionId,
  paymentBody,
  postPayment,
} from './utils/payments.js';
import { TestClock } from './utils/test-clock.js';

const KASHIER_CONNECTION = {
  provider: 'kashier',
  mode: 'test',
  credentials: {
    secretKey: 'e2e-kashier-secret',
    apiKey: 'e2e-kashier-payment-api-key',
    merchantId: 'MID-1-1',
  },
};

describe('background jobs', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let reconciliation: ReconciliationJob;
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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    clock.reset();
    kashier.down = false;
  });

  const paymentOf = (paymentId: string) =>
    prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { attempts: true },
    });

  const eventTypes = async (paymentId: string) =>
    (
      await prisma.outboxEvent.findMany({ where: { aggregateId: paymentId } })
    ).map((event) => event.eventType);

  /**
   * Runs reconciliation until this attempt was checked (after `after`, if given).
   * Other test files leave pending attempts behind, so a run may be busy with theirs first.
   */
  async function reconcileUntilChecked(attemptId: string, after?: Date) {
    for (let run = 0; run < 20; run++) {
      await reconciliation.runOnce();
      const attempt = await prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      if (attempt.lastCheckedAt && (!after || attempt.lastCheckedAt > after)) {
        return attempt;
      }
    }
    throw new Error('Reconciliation never checked the attempt');
  }

  async function pendingPayment(connection?: Record<string, unknown>) {
    const { apiKey } = await createPayingApp(
      app,
      connection ? [connection] : undefined,
    );
    const created = await postPayment(app, apiKey, paymentBody()).expect(201);
    return {
      apiKey,
      paymentId: created.body.paymentId as string,
      attemptId: created.body.payment.attempts[0].id as string,
      checkoutUrl: created.body.checkoutUrl as string,
    };
  }

  describe('reconciliation', () => {
    it('finds a payment whose customer paid but never came back, and marks it SUCCEEDED', async () => {
      const { paymentId, attemptId, checkoutUrl } = await pendingPayment();
      // Paid at the gateway; no return page, no webhook.
      await http()
        .post(
          `/v1/testing/fake-gateway/sessions/${fakeSessionId(checkoutUrl)}/complete`,
        )
        .send({ outcome: 'success' })
        .expect(200);
      expect((await paymentOf(paymentId)).status).toBe('PENDING');

      clock.advanceMinutes(11);
      await reconcileUntilChecked(attemptId);

      expect((await paymentOf(paymentId)).status).toBe('SUCCEEDED');
      expect(await eventTypes(paymentId)).toContain('payment.succeeded');
    });

    it('leaves attempts younger than RECONCILE_AFTER_MINUTES alone', async () => {
      const { attemptId } = await pendingPayment();

      await reconciliation.runOnce();

      const attempt = await prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      expect(attempt.lastCheckedAt).toBeNull();
      expect(attempt.status).toBe('PENDING');
    });

    it('asks about the same attempt again only after the recheck interval', async () => {
      const { attemptId } = await pendingPayment(KASHIER_CONNECTION);
      clock.advanceMinutes(11);
      const first = await reconcileUntilChecked(attemptId);
      expect(first.status).toBe('PENDING');

      clock.advanceMinutes(5);
      await reconciliation.runOnce();
      const tooSoon = await prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      expect(tooSoon.lastCheckedAt).toEqual(first.lastCheckedAt);

      clock.advanceMinutes(6);
      const second = await reconcileUntilChecked(
        attemptId,
        first.lastCheckedAt ?? undefined,
      );
      expect(second.lastCheckedAt?.getTime()).toBeGreaterThan(
        first.lastCheckedAt?.getTime() ?? 0,
      );
    });

    it('expires a checkout the gateway still calls pending after expiry plus grace', async () => {
      const { paymentId, attemptId } = await pendingPayment(KASHIER_CONNECTION);

      clock.advanceMinutes(60 + 6);
      await reconcileUntilChecked(attemptId);

      const payment = await paymentOf(paymentId);
      expect(payment.status).toBe('EXPIRED');
      expect(payment.attempts[0]).toMatchObject({
        status: 'EXPIRED',
        failureCode: 'CHECKOUT_EXPIRED',
      });
      expect(await eventTypes(paymentId)).toContain('payment.expired');
    });

    it('never expires a payment while the gateway cannot be asked', async () => {
      const { paymentId, attemptId } = await pendingPayment(KASHIER_CONNECTION);
      kashier.down = true;

      clock.advanceMinutes(60 + 6);
      const checked = await reconcileUntilChecked(attemptId);
      expect((await paymentOf(paymentId)).status).toBe('PENDING');

      // Kashier is back: the next check after the recheck interval expires it.
      kashier.down = false;
      clock.advanceMinutes(11);
      await reconcileUntilChecked(
        attemptId,
        checked.lastCheckedAt ?? undefined,
      );
      expect((await paymentOf(paymentId)).status).toBe('EXPIRED');
    });

    it('applies a late payment the gateway reports after the checkout expired', async () => {
      const { paymentId, attemptId } = await pendingPayment(KASHIER_CONNECTION);
      kashier.setStatus(attemptId, 'PAID');

      clock.advanceMinutes(60 + 6);
      await reconcileUntilChecked(attemptId);

      expect((await paymentOf(paymentId)).status).toBe('SUCCEEDED');
    });
  });

  describe('cleanup', () => {
    const DAY = 24 * 60 * 60_000;
    const ago = (ms: number) => new Date(Date.now() - ms);

    it('deletes only rows older than their retention, and keeps FAILED webhooks', async () => {
      const { clientAppId } = await createTestClientApp(app);
      const idempotency = (createdAt: Date) =>
        prisma.idempotencyRecord.create({
          data: {
            clientAppId,
            key: randomUUID(),
            requestHash: 'x',
            createdAt,
          },
        });
      const oldKey = await idempotency(ago(25 * 60 * 60_000));
      const freshKey = await idempotency(ago(60_000));

      const webhookEvent = (createdAt: Date) =>
        prisma.providerWebhookEvent.create({
          data: {
            provider: 'kashier',
            gatewayConnectionId: null,
            payload: {},
            signatureValid: false,
            createdAt,
          },
        });
      const oldEvent = await webhookEvent(ago(91 * DAY));
      const freshEvent = await webhookEvent(ago(DAY));

      const outbox = (
        status: 'DELIVERED' | 'SKIPPED' | 'FAILED',
        age: number,
      ) =>
        prisma.outboxEvent.create({
          data: {
            id: randomUUID(),
            clientAppId,
            aggregateType: 'payment',
            aggregateId: randomUUID(),
            eventType: 'payment.succeeded',
            payload: {},
            status,
            createdAt: ago(age),
          },
        });
      const oldDelivered = await outbox('DELIVERED', 31 * DAY);
      const oldSkipped = await outbox('SKIPPED', 31 * DAY);
      const oldFailed = await outbox('FAILED', 31 * DAY);
      const freshDelivered = await outbox('DELIVERED', DAY);

      const summary = await app.get(CleanupJob).runOnce();

      expect(summary.idempotencyRecords).toBeGreaterThanOrEqual(1);
      expect(summary.providerWebhookEvents).toBeGreaterThanOrEqual(1);
      expect(summary.outboxEvents).toBeGreaterThanOrEqual(2);
      const exists = {
        key: (id: string) => prisma.idempotencyRecord.count({ where: { id } }),
        event: (id: string) =>
          prisma.providerWebhookEvent.count({ where: { id } }),
        outbox: (id: string) => prisma.outboxEvent.count({ where: { id } }),
      };
      expect(await exists.key(oldKey.id)).toBe(0);
      expect(await exists.key(freshKey.id)).toBe(1);
      expect(await exists.event(oldEvent.id)).toBe(0);
      expect(await exists.event(freshEvent.id)).toBe(1);
      expect(await exists.outbox(oldDelivered.id)).toBe(0);
      expect(await exists.outbox(oldSkipped.id)).toBe(0);
      expect(await exists.outbox(oldFailed.id)).toBe(1);
      expect(await exists.outbox(freshDelivered.id)).toBe(1);
    });
  });
});
