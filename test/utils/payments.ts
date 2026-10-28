import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestClientApp, createTestConnection } from './admin.js';

export const RETURN_ORIGIN = 'https://shop.example.com';

/** A client app with a return origin and the given gateway connections (default: one fake connection). */
export async function createPayingApp(
  app: NestExpressApplication,
  connections: Array<Record<string, unknown>> = [
    { provider: 'fake', mode: 'test', credentials: {} },
  ],
  mode: 'test' | 'live' = 'test',
) {
  const clientApp = await createTestClientApp(app, {
    mode,
    returnOrigins: [RETURN_ORIGIN],
  });
  const connectionIds: string[] = [];
  for (const body of connections) {
    connectionIds.push(
      await createTestConnection(app, clientApp.clientAppId, body),
    );
  }
  return { ...clientApp, connectionIds };
}

export function paymentBody(overrides: Record<string, unknown> = {}) {
  return {
    externalOrderId: `order-${randomUUID()}`,
    amount: 10000,
    currency: 'EGP',
    customer: { email: 'customer@example.com', reference: 'cust-1' },
    description: 'e2e payment',
    returnUrl: `${RETURN_ORIGIN}/orders/done?x=1`,
    ...overrides,
  };
}

export function postPayment(
  app: NestExpressApplication,
  apiKey: string,
  body: Record<string, unknown>,
  idempotencyKey: string | null = randomUUID(),
) {
  const req = request(app.getHttpServer())
    .post('/v1/payments')
    .set('x-api-key', apiKey);
  if (idempotencyKey) req.set('idempotency-key', idempotencyKey);
  return req.send(body);
}

/** The fake session id is the last part of the fake checkoutUrl. */
export function fakeSessionId(checkoutUrl: string): string {
  return checkoutUrl.split('/sessions/')[1] ?? '';
}

/** Plays the customer: completes the fake checkout, then follows the gateway's redirect to our return page. */
export async function payAtFakeGateway(
  app: NestExpressApplication,
  payment: {
    checkoutUrl: string;
    attempts: Array<{ id: string; status: string }>;
  },
  outcome: 'success' | 'failure' | 'expire' | 'cancel' = 'success',
  paidAmountMinor?: number,
) {
  const server = app.getHttpServer();
  await request(server)
    .post(
      `/v1/testing/fake-gateway/sessions/${fakeSessionId(payment.checkoutUrl)}/complete`,
    )
    .send({ outcome, paidAmountMinor })
    .expect(200);
  const attempt = payment.attempts.find(
    (candidate) => candidate.status === 'PENDING',
  );
  return request(server).get(`/v1/checkout/return/${attempt?.id}`);
}
