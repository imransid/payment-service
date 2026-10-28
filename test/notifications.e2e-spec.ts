import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppConfig } from '../src/config/app-config.js';
import { OutboxRelay } from '../src/modules/notifications/application/outbox-relay.js';
import {
  signWebhook,
  verifyWebhookSignature,
} from '../src/modules/notifications/application/webhook-signature.js';
import {
  type FetchFn,
  HttpClient,
} from '../src/shared/infrastructure/http/http-client.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestClientApp, TEST_ADMIN_KEY } from './utils/admin.js';
import { createTestApp } from './utils/create-test-app.js';
import {
  createPayingApp,
  payAtFakeGateway,
  paymentBody,
  postPayment,
} from './utils/payments.js';

interface ReceivedHook {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Plays every client app's webhook URL: records each call and answers with a chosen status. */
class HookInbox {
  received: ReceivedHook[] = [];
  private readonly statuses = new Map<string, number>();

  answer(url: string, status: number): void {
    this.statuses.set(url, status);
  }

  to(url: string): ReceivedHook[] {
    return this.received.filter((hook) => hook.url === url);
  }

  readonly fetch: FetchFn = (url, init) => {
    this.received.push({
      url,
      headers: init.headers as Record<string, string>,
      body: init.body as string,
    });
    return Promise.resolve(
      new Response('ok', { status: this.statuses.get(url) ?? 200 }),
    );
  };
}

describe('outbound webhooks (outbox relay)', () => {
  let app: NestExpressApplication;
  let relay: OutboxRelay;
  let prisma: PrismaService;
  const inbox = new HookInbox();
  const http = () => request(app.getHttpServer());
  const admin = (req: request.Test) => req.set('x-admin-key', TEST_ADMIN_KEY);

  beforeAll(async () => {
    app = await createTestApp({
      configure: (builder) =>
        builder
          .overrideProvider(HttpClient)
          .useValue(new HttpClient(inbox.fetch)),
    });
    relay = app.get(OutboxRelay);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  const hookUrl = (clientAppId: string) =>
    `https://hooks.example.com/${clientAppId}`;

  const setEndpoint = (
    clientAppId: string,
    body: Record<string, unknown> = { url: hookUrl(clientAppId) },
  ) =>
    admin(
      http().put(`/v1/admin/client-apps/${clientAppId}/webhook-endpoint`),
    ).send(body);

  /**
   * Runs the relay until none of this client app's events is due any more.
   * Other test files create events at the same time, so one run may be busy with theirs.
   */
  async function drain(clientAppId: string): Promise<void> {
    for (let run = 0; run < 30; run++) {
      await relay.runOnce();
      const due = await prisma.outboxEvent.count({
        where: {
          clientAppId,
          status: 'PENDING',
          nextAttemptAt: { lte: new Date() },
        },
      });
      if (due === 0) return;
    }
    throw new Error('The relay did not get through the events');
  }

  async function paidPayment(apiKey: string): Promise<string> {
    const created = await postPayment(app, apiKey, paymentBody()).expect(201);
    await payAtFakeGateway(app, created.body.payment);
    return created.body.paymentId as string;
  }

  const eventsOf = (clientAppId: string) =>
    prisma.outboxEvent.findMany({
      where: { clientAppId },
      orderBy: { createdAt: 'asc' },
    });

  describe('webhook endpoint admin', () => {
    it('creates the endpoint and shows the signing secret only once', async () => {
      const { clientAppId } = await createTestClientApp(app);

      const created = await setEndpoint(clientAppId).expect(200);
      expect(created.body).toMatchObject({
        url: hookUrl(clientAppId),
        isEnabled: true,
        signingSecret: expect.stringMatching(/^whsec_[A-Za-z0-9_-]{43}$/),
      });
      const secret = created.body.signingSecret as string;

      const updated = await setEndpoint(clientAppId, {
        url: `${hookUrl(clientAppId)}/v2`,
        isEnabled: false,
      }).expect(200);
      expect(updated.body).toMatchObject({
        url: `${hookUrl(clientAppId)}/v2`,
        isEnabled: false,
        signingSecret: null,
      });

      const read = await admin(
        http().get(`/v1/admin/client-apps/${clientAppId}/webhook-endpoint`),
      ).expect(200);
      expect(read.body.signingSecret).toBeNull();
      expect(JSON.stringify(read.body)).not.toContain(secret);

      // Stored encrypted: the secret is not in the row, and the audit log never shows it.
      const row = await prisma.clientWebhookEndpoint.findUniqueOrThrow({
        where: { clientAppId },
      });
      expect(JSON.stringify(row)).not.toContain(secret);
      const audit = await admin(
        http().get(`/v1/admin/audit-logs?entityId=${clientAppId}`),
      ).expect(200);
      expect(
        (audit.body.items as Array<{ action: string }>).map((e) => e.action),
      ).toEqual(
        expect.arrayContaining([
          'webhook_endpoint.created',
          'webhook_endpoint.updated',
        ]),
      );
      expect(JSON.stringify(audit.body)).not.toContain(secret);
    });

    it('rotates the secret: a new one is shown once and the old one stops working', async () => {
      const { clientAppId } = await createTestClientApp(app);
      const first = (await setEndpoint(clientAppId).expect(200)).body
        .signingSecret as string;

      const rotated = await admin(
        http().post(
          `/v1/admin/client-apps/${clientAppId}/webhook-endpoint/rotate-secret`,
        ),
      ).expect(200);

      const second = rotated.body.signingSecret as string;
      expect(second).toMatch(/^whsec_/);
      expect(second).not.toBe(first);

      // The test receiver checks with the current secret: old signatures fail, new ones pass.
      const body = JSON.stringify({ id: 'evt-1', type: 'payment.created' });
      const sendSignedWith = (secret: string) => {
        const ts = Math.floor(Date.now() / 1000);
        return http()
          .post(`/v1/testing/webhook-receiver/${clientAppId}`)
          .set('content-type', 'application/json')
          .set('x-payment-signature', signWebhook(secret, ts, body))
          .set('x-payment-timestamp', String(ts))
          .send(body);
      };
      await sendSignedWith(first).expect(401);
      await sendSignedWith(second).expect(200);
    });

    it('removes the endpoint', async () => {
      const { clientAppId } = await createTestClientApp(app);
      await setEndpoint(clientAppId).expect(200);

      await admin(
        http().delete(`/v1/admin/client-apps/${clientAppId}/webhook-endpoint`),
      ).expect(204);

      const missing = await admin(
        http().get(`/v1/admin/client-apps/${clientAppId}/webhook-endpoint`),
      ).expect(404);
      expect(missing.body.error.code).toBe('WEBHOOK_ENDPOINT_NOT_FOUND');
    });

    it.each([
      ['plain http to a public host', 'http://hooks.example.com/x'],
      ['credentials in the URL', 'https://user:pass@hooks.example.com/x'],
      ['not a URL', 'hooks'],
    ])('rejects %s', async (_label, url) => {
      const { clientAppId } = await createTestClientApp(app);

      const response = await setEndpoint(clientAppId, { url }).expect(422);

      expect(response.body.error.code).toBe('INVALID_WEBHOOK_URL');
    });

    it('accepts http://localhost when running locally (for the test receiver)', async () => {
      const { clientAppId } = await createTestClientApp(app);

      await setEndpoint(clientAppId, {
        url: 'http://localhost:8086/v1/testing/webhook-receiver/x',
      }).expect(200);
    });

    it('answers 404 for an unknown client app and 401 without the admin key', async () => {
      const unknown = '00000000-0000-4000-8000-000000000000';
      const response = await setEndpoint(unknown).expect(404);
      expect(response.body.error.code).toBe('CLIENT_APP_NOT_FOUND');

      await http()
        .put(`/v1/admin/client-apps/${unknown}/webhook-endpoint`)
        .send({ url: hookUrl(unknown) })
        .expect(401);
    });
  });

  describe('delivery', () => {
    it('sends every payment event, signed, and marks it DELIVERED', async () => {
      const { clientAppId, apiKey } = await createPayingApp(app);
      const secret = (await setEndpoint(clientAppId).expect(200)).body
        .signingSecret as string;
      const paymentId = await paidPayment(apiKey);

      await drain(clientAppId);

      const hooks = inbox.to(hookUrl(clientAppId));
      const bodies = hooks.map(
        (hook) =>
          JSON.parse(hook.body) as {
            id: string;
            type: string;
            data: { paymentId: string; status: string };
          },
      );
      expect(bodies.map((body) => body.type).sort()).toEqual([
        'payment.created',
        'payment.succeeded',
      ]);
      for (const [index, hook] of hooks.entries()) {
        expect(hook.headers['x-payment-event-id']).toBe(bodies[index].id);
        expect(bodies[index].data.paymentId).toBe(paymentId);
        expect(
          verifyWebhookSignature({
            secret,
            rawBody: hook.body,
            signature: hook.headers['x-payment-signature'],
            timestamp: hook.headers['x-payment-timestamp'],
            nowSeconds: Math.floor(Date.now() / 1000),
          }),
        ).toBe(true);
      }

      const listed = await admin(
        http().get(`/v1/admin/webhook-events?clientAppId=${clientAppId}`),
      ).expect(200);
      expect(listed.body.total).toBe(2);
      expect(
        (listed.body.items as Array<{ status: string }>).map((e) => e.status),
      ).toEqual(['DELIVERED', 'DELIVERED']);

      const succeeded = (
        listed.body.items as Array<{ id: string; type: string }>
      ).find((e) => e.type === 'payment.succeeded');
      const detail = await admin(
        http().get(`/v1/admin/webhook-events/${succeeded?.id}`),
      ).expect(200);
      expect(detail.body).toMatchObject({
        paymentId,
        status: 'DELIVERED',
        attempts: 1,
        data: { paymentId, status: 'SUCCEEDED' },
        deliveries: [
          {
            attemptNumber: 1,
            succeeded: true,
            responseStatus: 200,
            isManualResend: false,
          },
        ],
      });
    });

    it('retries a failing endpoint later, gives up after the last try, and can be resent by hand', async () => {
      const { clientAppId, apiKey } = await createPayingApp(app);
      await setEndpoint(clientAppId).expect(200);
      inbox.answer(hookUrl(clientAppId), 500);
      await postPayment(app, apiKey, paymentBody()).expect(201);

      const before = Date.now();
      await drain(clientAppId);

      const [event] = await eventsOf(clientAppId);
      expect(event).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        lastError: 'HTTP 500',
      });
      // First retry waits 30 seconds.
      const wait = event.nextAttemptAt.getTime() - before;
      expect(wait).toBeGreaterThanOrEqual(29_000);
      expect(wait).toBeLessThan(40_000);

      // Not due yet: another run does not send it again.
      await relay.runOnce();
      expect(inbox.to(hookUrl(clientAppId))).toHaveLength(1);

      // Jump to the last allowed try.
      const { maxAttempts } = app.get(AppConfig).outbox;
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: { attempts: maxAttempts - 1, nextAttemptAt: new Date(0) },
      });
      await drain(clientAppId);

      const failed = await admin(
        http().get(
          `/v1/admin/webhook-events?clientAppId=${clientAppId}&status=FAILED`,
        ),
      ).expect(200);
      expect(failed.body.items).toEqual([
        expect.objectContaining({
          id: event.id,
          status: 'FAILED',
          attempts: maxAttempts,
        }),
      ]);
      const failures = await admin(
        http().get(
          `/v1/admin/webhook-deliveries?clientAppId=${clientAppId}&succeeded=false`,
        ),
      ).expect(200);
      expect(failures.body.total).toBe(2);

      // The client app is fixed: resend by hand.
      inbox.answer(hookUrl(clientAppId), 200);
      const resent = await admin(
        http()
          .post(`/v1/admin/webhook-events/${event.id}/resend`)
          .set('x-admin-actor', 'rafa'),
      ).expect(200);
      expect(resent.body).toMatchObject({
        event: { id: event.id, status: 'DELIVERED' },
        delivery: {
          eventId: event.id,
          attemptNumber: 3,
          isManualResend: true,
          succeeded: true,
          responseStatus: 200,
        },
      });

      const audit = await admin(
        http().get(`/v1/admin/audit-logs?entityId=${event.id}`),
      ).expect(200);
      expect(audit.body.items).toEqual([
        expect.objectContaining({
          actor: 'admin:rafa',
          action: 'webhook_event.resent',
          entityType: 'webhook_event',
        }),
      ]);
    });

    it('answers 200 with succeeded=false when a resend fails, and keeps the status', async () => {
      const { clientAppId, apiKey } = await createPayingApp(app);
      await setEndpoint(clientAppId).expect(200);
      await postPayment(app, apiKey, paymentBody()).expect(201);
      await drain(clientAppId);
      const [event] = await eventsOf(clientAppId);
      inbox.answer(hookUrl(clientAppId), 503);

      const resent = await admin(
        http().post(`/v1/admin/webhook-events/${event.id}/resend`),
      ).expect(200);

      expect(resent.body).toMatchObject({
        event: { status: 'DELIVERED' },
        delivery: { succeeded: false, responseStatus: 503, error: 'HTTP 503' },
      });
    });

    it('marks events SKIPPED when there is no endpoint, and refuses to resend them until one is set', async () => {
      const { clientAppId, apiKey } = await createPayingApp(app);
      await postPayment(app, apiKey, paymentBody()).expect(201);

      await drain(clientAppId);

      const [event] = await eventsOf(clientAppId);
      expect(event).toMatchObject({
        status: 'SKIPPED',
        lastError: 'The client app has no webhook endpoint',
      });
      const refused = await admin(
        http().post(`/v1/admin/webhook-events/${event.id}/resend`),
      ).expect(409);
      expect(refused.body.error.code).toBe('NO_WEBHOOK_ENDPOINT');

      await setEndpoint(clientAppId).expect(200);
      const resent = await admin(
        http().post(`/v1/admin/webhook-events/${event.id}/resend`),
      ).expect(200);
      expect(resent.body.event.status).toBe('DELIVERED');
    });

    it('marks events SKIPPED while the endpoint is paused, and refuses to resend', async () => {
      const { clientAppId, apiKey } = await createPayingApp(app);
      await setEndpoint(clientAppId, {
        url: hookUrl(clientAppId),
        isEnabled: false,
      }).expect(200);
      await postPayment(app, apiKey, paymentBody()).expect(201);

      await drain(clientAppId);

      const [event] = await eventsOf(clientAppId);
      expect(event.status).toBe('SKIPPED');
      expect(inbox.to(hookUrl(clientAppId))).toHaveLength(0);
      const refused = await admin(
        http().post(`/v1/admin/webhook-events/${event.id}/resend`),
      ).expect(409);
      expect(refused.body.error.code).toBe('WEBHOOK_ENDPOINT_DISABLED');
    });

    it('never sends an event twice when two relays run at the same time', async () => {
      const { clientAppId, apiKey } = await createPayingApp(app);
      await setEndpoint(clientAppId).expect(200);
      for (let i = 0; i < 3; i++) {
        await postPayment(app, apiKey, paymentBody()).expect(201);
      }

      await Promise.all([relay.runOnce(), relay.runOnce(), relay.runOnce()]);
      await drain(clientAppId);

      const ids = inbox
        .to(hookUrl(clientAppId))
        .map((hook) => hook.headers['x-payment-event-id']);
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
    });

    it('answers 404 for an unknown event and 401 without the admin key', async () => {
      const unknown = '00000000-0000-4000-8000-000000000000';
      const missing = await admin(
        http().get(`/v1/admin/webhook-events/${unknown}`),
      ).expect(404);
      expect(missing.body.error.code).toBe('WEBHOOK_EVENT_NOT_FOUND');
      await admin(
        http().post(`/v1/admin/webhook-events/${unknown}/resend`),
      ).expect(404);
      await http().get('/v1/admin/webhook-events').expect(401);
      await http().get('/v1/admin/webhook-deliveries').expect(401);
    });
  });

  describe('test webhook receiver', () => {
    const receiverPath = (clientAppId: string) =>
      `/v1/testing/webhook-receiver/${clientAppId}`;

    function signed(secret: string, body: string, timestamp?: number) {
      const ts = timestamp ?? Math.floor(Date.now() / 1000);
      return {
        'content-type': 'application/json',
        'x-payment-signature': signWebhook(secret, ts, body),
        'x-payment-timestamp': String(ts),
        'x-payment-event-id': 'evt-1',
      };
    }

    it('accepts a correctly signed webhook and lists it for the client app only', async () => {
      const { clientAppId, apiKey } = await createTestClientApp(app);
      const other = await createTestClientApp(app);
      const secret = (await setEndpoint(clientAppId).expect(200)).body
        .signingSecret as string;
      const body = JSON.stringify({
        id: 'evt-1',
        type: 'payment.succeeded',
        data: { paymentId: 'p-1' },
      });

      const receipt = await http()
        .post(receiverPath(clientAppId))
        .set(signed(secret, body))
        .send(body)
        .expect(200);
      expect(receipt.body).toEqual({ received: true, signatureValid: true });

      const listed = await http()
        .get('/v1/testing/webhook-receiver/events')
        .set('x-api-key', apiKey)
        .expect(200);
      expect(listed.body.items).toEqual([
        expect.objectContaining({
          eventId: 'evt-1',
          type: 'payment.succeeded',
          paymentId: 'p-1',
          signatureValid: true,
        }),
      ]);

      const othersView = await http()
        .get('/v1/testing/webhook-receiver/events')
        .set('x-api-key', other.apiKey)
        .expect(200);
      expect(othersView.body.items).toEqual([]);
    });

    it.each([
      ['a wrong secret', (body: string) => signed('whsec_wrong', body)],
      [
        'an old timestamp (replay)',
        (body: string, secret: string) =>
          signed(secret, body, Math.floor(Date.now() / 1000) - 3600),
      ],
      ['no signature', () => ({ 'content-type': 'application/json' })],
    ])('rejects %s with 401', async (_label, headers) => {
      const { clientAppId } = await createTestClientApp(app);
      const secret = (await setEndpoint(clientAppId).expect(200)).body
        .signingSecret as string;
      const body = JSON.stringify({ id: 'evt-1', type: 'payment.created' });

      const response = await http()
        .post(receiverPath(clientAppId))
        .set(headers(body, secret))
        .send(body)
        .expect(401);

      expect(response.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    });

    it('answers with the status asked for in respondWith', async () => {
      const { clientAppId } = await createTestClientApp(app);
      const secret = (await setEndpoint(clientAppId).expect(200)).body
        .signingSecret as string;
      const body = JSON.stringify({ id: 'evt-1', type: 'payment.created' });

      await http()
        .post(`${receiverPath(clientAppId)}?respondWith=500`)
        .set(signed(secret, body))
        .send(body)
        .expect(500);
    });

    it('needs an API key to list', async () => {
      await http().get('/v1/testing/webhook-receiver/events').expect(401);
    });
  });
});
