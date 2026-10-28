import { randomUUID } from 'node:crypto';
import type { FetchFn } from '../../src/shared/infrastructure/http/http-client.js';
import {
  kashierSignature,
  kashierSignaturePayload,
} from '../../src/modules/gateways/providers/kashier/kashier-webhook.js';

interface FakeKashierSession {
  order: string;
  amount: string;
  currency: string;
  status: string;
  orderId: string;
}

/**
 * A stand-in for Kashier's test API, for e2e tests. It answers the two documented endpoints
 * (POST /v3/payment/sessions, GET /v3/payment/sessions/{id}/payment) with the documented shapes,
 * so the real Kashier adapter runs unchanged. Tests set session statuses with pay() and
 * switch the whole API off with `down = true`.
 */
export class FakeKashier {
  readonly sessions = new Map<string, FakeKashierSession>();
  down = false;

  readonly fetch: FetchFn = (url, init) => {
    if (this.down) return Promise.reject(new TypeError('fetch failed'));
    const path = new URL(url).pathname;

    if (init.method === 'POST' && path === '/v3/payment/sessions') {
      const body = JSON.parse(init.body as string) as Record<string, string>;
      const id = randomUUID().replace(/-/g, '').slice(0, 24);
      this.sessions.set(id, {
        order: body['order'] ?? '',
        amount: body['amount'] ?? '',
        currency: body['currency'] ?? '',
        status: 'CREATED',
        orderId: 'NA',
      });
      return json(200, {
        _id: id,
        status: 'CREATED',
        sessionUrl: `https://payments.kashier.io/session/${id}?mode=test`,
      });
    }

    const match = /^\/v3\/payment\/sessions\/([^/]+)\/payment$/.exec(path);
    if (init.method === 'GET' && match) {
      const session = this.sessions.get(match[1] ?? '');
      if (!session)
        return json(404, { messages: { en: 'Payment session not found' } });
      return json(200, {
        message: 'success',
        data: {
          sessionId: match[1],
          status: session.status,
          merchantOrderId: session.order,
          amount: session.amount,
          currency: session.currency,
          orderId: session.orderId,
        },
      });
    }
    return json(404, { message: 'not found' });
  };

  /** Finds the session created for our order reference (the attempt id). */
  sessionFor(orderReference: string): [string, FakeKashierSession] {
    const found = [...this.sessions.entries()].find(
      ([, s]) => s.order === orderReference,
    );
    if (!found)
      throw new Error(`No fake Kashier session for ${orderReference}`);
    return found;
  }

  /** What Kashier's API will report for that order from now on. */
  setStatus(orderReference: string, status: string, amount?: string): void {
    const [, session] = this.sessionFor(orderReference);
    session.status = status;
    session.orderId = randomUUID();
    if (amount) session.amount = amount;
  }
}

/** A Kashier-style webhook body for an order, signed with the Payment API Key. */
export function signedKashierWebhook(
  apiKey: string,
  input: {
    orderReference: string;
    status?: string;
    transactionId?: string;
    event?: string;
  },
): { body: string; signature: string } {
  const data: Record<string, unknown> = {
    amount: 100,
    channel: 'online | e-commerce',
    currency: 'EGP',
    kashierOrderId: randomUUID(),
    merchantOrderId: input.orderReference,
    method: 'card',
    orderReference: 'TEST-ORD-1',
    status: input.status ?? 'SUCCESS',
    transactionId: input.transactionId ?? `TX-${randomUUID()}`,
    transactionResponseCode: '00',
  };
  data['signatureKeys'] = Object.keys(data);
  const signature = kashierSignature(
    kashierSignaturePayload(data, data['signatureKeys'] as string[]),
    apiKey,
  );
  return {
    body: JSON.stringify({ event: input.event ?? 'pay', data }),
    signature,
  };
}

function json(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}
