import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { telrAdviceCheck } from '../../src/modules/gateways/providers/telr/telr-webhook.js';
import type { FetchFn } from '../../src/shared/infrastructure/http/http-client.js';

interface FakeTelrOrder {
  cartid: string;
  amount: string;
  currency: string;
  /** Telr order status code: 1 pending, 2 on hold, 3 paid, -1 expired, -3 declined ... */
  code: number;
}

/**
 * A stand-in for Telr, for e2e tests. It answers order.json ("create", "check") and
 * remote.xml (refunds) with the documented shapes, so the real Telr adapter runs unchanged.
 * Tests set order statuses with setStatus(), and switch the API off with `down = true`.
 */
export class FakeTelr {
  readonly orders = new Map<string, FakeTelrOrder>();
  /** Every refund request body (XML), in order. */
  readonly refunds: string[] = [];
  down = false;

  readonly fetch: FetchFn = (url, init) => {
    if (this.down) return Promise.reject(new TypeError('fetch failed'));
    const path = new URL(url).pathname;

    if (path === '/gateway/order.json') {
      const body = JSON.parse(init.body as string) as {
        method: string;
        order: Record<string, string>;
      };
      if (body.method === 'create') {
        const ref = randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase();
        this.orders.set(ref, {
          cartid: body.order['cartid'] ?? '',
          amount: body.order['amount'] ?? '',
          currency: body.order['currency'] ?? '',
          code: 1,
        });
        return json({
          method: 'create',
          order: {
            ref,
            url: `https://secure.telr.com/gateway/process.html?o=${ref}`,
          },
        });
      }
      const order = this.orders.get(body.order['ref'] ?? '');
      if (!order) {
        return json({
          method: 'check',
          error: {
            message: 'E01:Invalid request',
            note: 'Invalid order reference',
          },
        });
      }
      return json({
        method: 'check',
        order: {
          ref: body.order['ref'],
          cartid: order.cartid,
          amount: order.amount,
          currency: order.currency,
          status: { code: order.code, text: String(order.code) },
        },
      });
    }

    if (path === '/gateway/remote.xml') {
      this.refunds.push(init.body as string);
      const xml = readFileSync(
        'test/fixtures/telr/refund-response-authorised.xml',
        'utf8',
      );
      return Promise.resolve(new Response(xml, { status: 200 }));
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };

  /** The order created for our cart id (the attempt id). */
  orderFor(cartid: string): [string, FakeTelrOrder] {
    const found = [...this.orders.entries()].find(
      ([, order]) => order.cartid === cartid,
    );
    if (!found) throw new Error(`No fake Telr order for ${cartid}`);
    return found;
  }

  /** What Telr's check will report for that cart from now on. */
  setStatus(cartid: string, code: number): void {
    this.orderFor(cartid)[1].code = code;
  }
}

/** A Transaction Advice for a cart, form-encoded and signed like Telr signs it. */
export function signedTelrAdvice(
  secret: string,
  fields: Record<string, string>,
): string {
  const advice: Record<string, string> = {
    tran_type: 'sale',
    tran_class: 'ecom',
    tran_test: '1',
    tran_ref: String(randomInt(1e11, 1e12)),
    tran_currency: 'EGP',
    tran_amount: '100.00',
    tran_desc: 'e2e payment',
    tran_status: 'A',
    tran_authcode: '123456',
    tran_authmessage: 'Authorised',
    bill_fname: 'Sara',
    bill_email: 'sara@example.com',
    card_last4: '1111',
    ...fields,
  };
  advice['tran_check'] = telrAdviceCheck(advice, secret);
  return new URLSearchParams(advice).toString();
}

function json(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
}
