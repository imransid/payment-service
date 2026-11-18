import { readFileSync } from 'node:fs';
import { Money } from '../../../../shared/domain/money.js';
import {
  type FetchFn,
  HttpClient,
} from '../../../../shared/infrastructure/http/http-client.js';
import type { CreateCheckoutInput } from '../../application/payment-provider.port.js';
import {
  describeProviderContract,
  type SignedWebhook,
} from '../payment-provider.contract.js';
import { TelrPaymentProvider } from './telr.provider.js';
import { mapTelrOrderStatus } from './telr-status.js';
import { telrAdviceCheck } from './telr-webhook.js';

// The adapter talks to a fake fetch that answers with the shapes from Telr's docs
// (test/fixtures/telr, see SOURCES.md there).
const fixture = (name: string) =>
  readFileSync(`test/fixtures/telr/${name}`, 'utf8');
const json = (name: string) =>
  JSON.parse(fixture(name)) as Record<string, unknown>;

const CREDENTIALS = {
  storeId: '15996',
  authKey: 'test-auth-key',
  adviceSecret: 'test-advice-secret',
  remoteKey: 'test-remote-key',
};

function telrWith(answers: Array<{ status: number; body: unknown } | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error('unexpected call');
    if (next instanceof Error) return Promise.reject(next);
    const text =
      typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
    return Promise.resolve(new Response(text, { status: next.status }));
  };
  const telr = new TelrPaymentProvider(
    new HttpClient(fetchFn, () => Promise.resolve()),
  );
  const sentJson = (index = 0) =>
    JSON.parse(calls[index]?.init.body as string) as Record<string, unknown>;
  return { telr, calls, sentJson };
}

/** The documented check answer, for our cart, with this status code and amount. */
function checkAnswer(code: number, cartid = 'cart-1', amount = '150.00') {
  const body = json('check-response.json');
  const order = body['order'] as Record<string, unknown>;
  return {
    status: 200,
    body: {
      ...body,
      order: { ...order, cartid, amount, status: { code, text: 'x' } },
    },
  };
}

const checkoutInput = (
  overrides: Partial<CreateCheckoutInput> = {},
): CreateCheckoutInput => ({
  mode: 'test',
  orderReference: 'cart-1',
  amount: Money.ofMinor(15000, 'AED'),
  description: 'Haircut at Salon 7',
  customer: { email: 'customer@example.com', reference: 'cust-1' },
  language: 'en',
  returnUrl: 'https://payments.example.com/v1/checkout/return/cart-1',
  webhookUrl: 'https://payments.example.com/v1/webhooks/telr',
  expiresAt: new Date('2030-01-28T17:27:32.359Z'),
  ...overrides,
});

const statusInput = {
  mode: 'test' as const,
  sessionId: 'OrderRef',
  orderReference: 'cart-1',
  currency: 'AED',
};

const refundInput = {
  mode: 'test' as const,
  refundId: 'ref_1',
  providerOrderId: 'OrderRef',
  providerTransactionId: '040023658234',
  amount: Money.ofMinor(2500, 'AED'),
};

describe('TelrPaymentProvider', () => {
  describe('createCheckout', () => {
    it('sends the documented create request and reads order.ref and order.url', async () => {
      const { telr, calls, sentJson } = telrWith([
        { status: 200, body: json('create-response.json') },
      ]);

      const result = await telr.createCheckout(checkoutInput(), CREDENTIALS);

      expect(result).toMatchObject({
        sessionId: 'OrderRef',
        checkoutUrl: 'https://secure.telr.com/gateway/process.html?o=OrderRef',
      });
      expect(calls[0]?.url).toBe('https://secure.telr.com/gateway/order.json');
      expect(sentJson()).toEqual({
        method: 'create',
        store: 15996,
        authkey: 'test-auth-key',
        framed: 0,
        order: {
          cartid: 'cart-1',
          test: '1',
          amount: '150.00',
          currency: 'AED',
          description: 'Haircut at Salon 7',
        },
        return: {
          authorised: 'https://payments.example.com/v1/checkout/return/cart-1',
          declined: 'https://payments.example.com/v1/checkout/return/cart-1',
          cancelled: 'https://payments.example.com/v1/checkout/return/cart-1',
        },
      });
    });

    it('sends test "0" for live connections and a fixed description when there is none', async () => {
      const { telr, sentJson } = telrWith([
        { status: 200, body: json('create-response.json') },
      ]);

      await telr.createCheckout(
        checkoutInput({ mode: 'live', description: undefined }),
        CREDENTIALS,
      );

      expect(sentJson()['order']).toMatchObject({
        test: '0',
        description: 'Payment',
      });
    });

    it("turns an error sent with HTTP 200 into a non-retryable error with Telr's message", async () => {
      const { telr } = telrWith([
        { status: 200, body: json('create-error-duplicate.json') },
      ]);

      await expect(
        telr.createCheckout(checkoutInput(), CREDENTIALS),
      ).rejects.toMatchObject({
        retryable: false,
        message: expect.stringContaining('E56:Duplicate transaction'),
        details: { providerCode: 'E56' },
      });
    });
  });

  describe('getPaymentStatus', () => {
    it('sends the documented check request', async () => {
      const { telr, sentJson } = telrWith([checkAnswer(1)]);

      const result = await telr.getPaymentStatus(statusInput, CREDENTIALS);

      expect(result).toMatchObject({ status: 'PENDING', providerStatus: '1' });
      expect(sentJson()).toEqual({
        method: 'check',
        store: 15996,
        authkey: 'test-auth-key',
        order: { ref: 'OrderRef' },
      });
    });

    it('reads code 3 as SUCCEEDED with the paid amount', async () => {
      const { telr } = telrWith([checkAnswer(3)]);

      const result = await telr.getPaymentStatus(statusInput, CREDENTIALS);

      expect(result.status).toBe('SUCCEEDED');
      expect(result.paidAmount?.equals(Money.ofMinor(15000, 'AED'))).toBe(true);
    });

    it('reads code 2 as ON_HOLD (authorised, held for review), never as paid', async () => {
      const { telr } = telrWith([checkAnswer(2)]);

      const result = await telr.getPaymentStatus(statusInput, CREDENTIALS);

      expect(result.status).toBe('ON_HOLD');
      expect(result.paidAmount).toBeUndefined();
    });

    it('retries the read-only check once after a 5xx', async () => {
      const { telr, calls } = telrWith([
        { status: 503, body: {} },
        checkAnswer(1),
      ]);

      await telr.getPaymentStatus(statusInput, CREDENTIALS);

      expect(calls).toHaveLength(2);
    });

    it('treats the documented check error as non-retryable', async () => {
      const { telr } = telrWith([
        { status: 200, body: json('check-error.json') },
      ]);

      await expect(
        telr.getPaymentStatus(statusInput, CREDENTIALS),
      ).rejects.toMatchObject({ retryable: false });
    });

    it.each([
      ['1', 'PENDING'],
      ['2', 'ON_HOLD'],
      ['3', 'SUCCEEDED'],
      ['4', 'PENDING'],
      ['-1', 'EXPIRED'],
      ['-2', 'CANCELLED'],
      ['-3', 'FAILED'],
      ['-4', 'PENDING'],
      ['99', 'PENDING'],
      ['UNKNOWN', 'PENDING'],
    ])('maps order status %s to %s', (code, ours) => {
      expect(mapTelrOrderStatus(code)).toBe(ours);
    });
  });

  describe('refund', () => {
    it('sends the documented Remote API XML, against the transaction ref', async () => {
      const { telr, calls } = telrWith([
        { status: 200, body: fixture('refund-response-authorised.xml') },
      ]);

      const result = await telr.refund(refundInput, CREDENTIALS);

      expect(result).toMatchObject({
        status: 'SUCCEEDED',
        providerRefundId: '040023658234',
      });
      expect(calls[0]?.url).toBe('https://secure.telr.com/gateway/remote.xml');
      expect(calls[0]?.init.headers).toMatchObject({
        'content-type': 'application/xml',
      });
      expect(calls[0]?.init.body).toBe(
        '<?xml version="1.0" encoding="UTF-8"?><remote><store>15996</store>' +
          '<key>test-remote-key</key><tran><type>refund</type><class>ecom</class>' +
          '<currency>AED</currency><amount>25.00</amount><ref>040023658234</ref>' +
          '<test>1</test></tran></remote>',
      );
    });

    it('reads the documented decline as FAILED with its message', async () => {
      const { telr } = telrWith([
        { status: 200, body: fixture('refund-response-declined.xml') },
      ]);

      const result = await telr.refund(refundInput, CREDENTIALS);

      expect(result).toMatchObject({
        status: 'FAILED',
        failureCode: 'TELR_ERROR_05',
        failureMessage: 'Telr refused the refund: DECLINED: Do not honour',
      });
    });

    it('keeps E 99 "Unknown error" PENDING for an admin (outcome unknown)', async () => {
      const { telr } = telrWith([
        {
          status: 200,
          body: '<remote><auth><status>E</status><code>99</code><message>Unknown error</message></auth></remote>',
        },
      ]);

      expect((await telr.refund(refundInput, CREDENTIALS)).status).toBe(
        'PENDING',
      );
    });

    it.each([
      ['no remoteKey', { ...CREDENTIALS, remoteKey: '' }, refundInput],
      [
        'no transaction ref',
        CREDENTIALS,
        { ...refundInput, providerTransactionId: null },
      ],
    ])(
      'refuses without calling Telr when there is %s',
      async (_label, credentials, input) => {
        const { telr, calls } = telrWith([]);

        await expect(telr.refund(input, credentials)).rejects.toMatchObject({
          retryable: false,
        });
        expect(calls).toHaveLength(0);
      },
    );
  });
});

// The shared rules every adapter must follow, fed with Telr's documented answers.
describeProviderContract('telr', {
  makeAdapter: (fetchFn) =>
    new TelrPaymentProvider(new HttpClient(fetchFn, () => Promise.resolve())),
  credentials: CREDENTIALS,
  optionalCredentialFields: ['remoteKey'],
  publicCredentialFields: ['storeId'],
  api: {
    createRefused: { status: 200, body: json('create-error-duplicate.json') },
    status: ({ orderReference, outcome, amount }) => ({
      status: 200,
      body: {
        method: 'check',
        order: {
          ref: 'OrderRef',
          cartid: orderReference,
          amount: amount.toMajorString(),
          currency: amount.currency.code,
          status: { code: outcome === 'paid' ? 3 : 77, text: 'x' },
        },
      },
    }),
    refundRefused: {
      status: 200,
      body: fixture('refund-response-declined.xml'),
    },
  },
  webhooks: {
    valid: telrAdvice(CREDENTIALS.adviceSecret),
    tampered: telrAdvice(CREDENTIALS.adviceSecret, { tran_amount: '1.00' }),
    wrongSecret: telrAdvice('another-secret'),
    unsigned: telrAdvice(null),
  },
});

/** A form-encoded Transaction Advice, signed with the documented tran_check formula. */
function telrAdvice(
  secret: string | null,
  changeAfterSigning: Record<string, string> = {},
): SignedWebhook {
  const fields: Record<string, string> = {
    tran_store: CREDENTIALS.storeId,
    tran_type: 'sale',
    tran_class: 'ecom',
    tran_test: '1',
    tran_ref: '040023658234',
    tran_currency: 'AED',
    tran_amount: '150.00',
    tran_cartid: 'contract-order-1',
    tran_desc: 'Haircut',
    tran_status: 'A',
    tran_authcode: '123456',
    tran_authmessage: 'Authorised',
  };
  if (secret) fields['tran_check'] = telrAdviceCheck(fields, secret);
  const body = { ...fields, ...changeAfterSigning };
  return {
    rawBody: Buffer.from(new URLSearchParams(body).toString()),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  };
}
