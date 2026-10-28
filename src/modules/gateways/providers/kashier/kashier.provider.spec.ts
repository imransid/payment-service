import { readFileSync } from 'node:fs';
import { Money } from '../../../../shared/domain/money.js';
import {
  type FetchFn,
  HttpClient,
} from '../../../../shared/infrastructure/http/http-client.js';
import type { CreateCheckoutInput } from '../../application/payment-provider.port.js';
import { ProviderRequestError } from '../../application/provider-request.error.js';
import { KashierPaymentProvider } from './kashier.provider.js';
import {
  KNOWN_KASHIER_SESSION_STATUSES,
  mapKashierSessionStatus,
} from './kashier-status.js';

// Contract tests: the adapter talks to a fake fetch that answers with the examples from
// Kashier's own docs (test/fixtures/kashier, see SOURCES.md there).
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(`test/fixtures/kashier/${name}`, 'utf8')) as Record<
    string,
    unknown
  >;

const CREDENTIALS = {
  secretKey: 'test-secret-key',
  apiKey: 'test-payment-api-key',
  merchantId: 'MID-123-456',
};

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}

function kashierWith(
  responses: Array<{ status: number; body: unknown } | Error>,
) {
  const calls: RecordedCall[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push({
      url,
      method: String(init.method),
      headers: init.headers as Record<string, string>,
      body: init.body
        ? (JSON.parse(init.body as string) as Record<string, unknown>)
        : undefined,
    });
    const next = responses.shift();
    if (!next) throw new Error('unexpected call');
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(
      new Response(JSON.stringify(next.body), { status: next.status }),
    );
  };
  const kashier = new KashierPaymentProvider(
    new HttpClient(fetchFn, () => Promise.resolve()),
  );
  return { kashier, calls };
}

function checkoutInput(
  overrides: Partial<CreateCheckoutInput> = {},
): CreateCheckoutInput {
  return {
    mode: 'test',
    orderReference: 'att_7f3c',
    amount: Money.ofMinor(10000, 'EGP'),
    description: 'Haircut at Salon 7',
    customer: { email: 'customer@example.com', reference: 'cust-1' },
    language: 'ar',
    returnUrl: 'https://payments.example.com/v1/checkout/return/att_7f3c',
    webhookUrl: 'https://payments.example.com/v1/webhooks/kashier/conn-1',
    expiresAt: new Date('2030-01-28T17:27:32.359Z'),
    ...overrides,
  };
}

describe('KashierPaymentProvider (contract)', () => {
  describe('createCheckout', () => {
    it('sends the documented request and reads _id and sessionUrl', async () => {
      const { kashier, calls } = kashierWith([
        { status: 200, body: fixture('create-session-response.json') },
      ]);

      const result = await kashier.createCheckout(checkoutInput(), CREDENTIALS);

      expect(result).toMatchObject({
        sessionId: '67adc07584f10c00121f6739',
        checkoutUrl:
          'https://payments.kashier.io/session/67adc07584f10c00121f6739?mode=test',
      });
      const [call] = calls;
      expect(call?.method).toBe('POST');
      expect(call?.url).toBe('https://test-api.kashier.io/v3/payment/sessions');
      expect(call?.headers).toMatchObject({
        authorization: 'test-secret-key',
        'api-key': 'test-payment-api-key',
      });
      expect(call?.body).toEqual({
        expireAt: '2030-01-28T17:27:32.359Z',
        maxFailureAttempts: 3,
        amount: '100.00',
        currency: 'EGP',
        order: 'att_7f3c',
        merchantId: 'MID-123-456',
        merchantRedirect:
          'https://payments.example.com/v1/checkout/return/att_7f3c',
        type: 'one-time',
        display: 'ar',
        customer: { email: 'customer@example.com', reference: 'cust-1' },
        allowedMethods: 'card,wallet',
        description: 'Haircut at Salon 7',
        serverWebhook:
          'https://payments.example.com/v1/webhooks/kashier/conn-1',
      });
    });

    it('uses only fields that appear in the documented request example', async () => {
      const { kashier, calls } = kashierWith([
        { status: 200, body: fixture('create-session-response.json') },
      ]);
      await kashier.createCheckout(
        checkoutInput({ connectedAccountRef: 'MID-452-644' }),
        CREDENTIALS,
      );

      const documented = new Set([
        ...Object.keys(fixture('create-session-request.json')),
        'connectedAccount', // documented in the Connected accounts guide
      ]);
      for (const field of Object.keys(calls[0]?.body ?? {})) {
        expect(documented, field).toContain(field);
      }
      expect(calls[0]?.body?.['connectedAccount']).toEqual({
        merchantId: 'MID-452-644',
      });
    });

    it('uses the live host for live connections', async () => {
      const { kashier, calls } = kashierWith([
        { status: 200, body: fixture('create-session-response.json') },
      ]);
      await kashier.createCheckout(
        checkoutInput({ mode: 'live' }),
        CREDENTIALS,
      );

      expect(calls[0]?.url).toBe('https://api.kashier.io/v3/payment/sessions');
    });

    it('does not send a localhost webhook URL Kashier could never reach', async () => {
      const { kashier, calls } = kashierWith([
        { status: 200, body: fixture('create-session-response.json') },
      ]);
      await kashier.createCheckout(
        checkoutInput({
          webhookUrl: 'http://localhost:8086/v1/webhooks/kashier/c',
        }),
        CREDENTIALS,
      );

      expect(calls[0]?.body).not.toHaveProperty('serverWebhook');
    });

    it("turns a documented validation error into a non-retryable error with Kashier's message", async () => {
      const { kashier } = kashierWith([
        { status: 400, body: fixture('error-merchant-id-format-400.json') },
      ]);

      const error = await kashier
        .createCheckout(checkoutInput(), CREDENTIALS)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderRequestError);
      expect(error).toMatchObject({
        retryable: false,
        details: { httpStatus: 400 },
      });
      expect((error as Error).message).toContain('Invalid merchantId format');
      expect((error as Error).message).not.toContain('test-secret-key');
    });

    it('marks 5xx and timeouts as retryable, so a fallback connection can be tried', async () => {
      const timeout = new Error('timeout');
      timeout.name = 'TimeoutError';
      const serverError = kashierWith([
        { status: 502, body: { message: 'bad gateway' } },
      ]);
      const noAnswer = kashierWith([timeout]);

      await expect(
        serverError.kashier.createCheckout(checkoutInput(), CREDENTIALS),
      ).rejects.toMatchObject({ retryable: true });
      await expect(
        noAnswer.kashier.createCheckout(checkoutInput(), CREDENTIALS),
      ).rejects.toMatchObject({ retryable: true });
    });

    it('never retries the POST itself (a retry could create a second session)', async () => {
      const { kashier, calls } = kashierWith([{ status: 503, body: {} }]);

      await kashier
        .createCheckout(checkoutInput(), CREDENTIALS)
        .catch(() => undefined);

      expect(calls).toHaveLength(1);
    });
  });

  describe('getPaymentStatus', () => {
    const statusInput = {
      mode: 'test' as const,
      sessionId: '67ada35e9d5266001295b153',
      orderReference: 'testOrder123',
      currency: 'EGP',
    };

    function sessionWith(status: string, extra: Record<string, unknown> = {}) {
      const body = fixture('get-session-payment-response.json');
      return {
        status: 200,
        body: {
          ...body,
          data: { ...(body['data'] as object), status, ...extra },
        },
      };
    }

    it('reads the documented pending example as PENDING, with Authorization only', async () => {
      const { kashier, calls } = kashierWith([
        { status: 200, body: fixture('get-session-payment-response.json') },
      ]);

      const result = await kashier.getPaymentStatus(statusInput, CREDENTIALS);

      expect(result).toMatchObject({
        status: 'PENDING',
        providerStatus: 'PENDING',
      });
      expect(result.providerOrderId).toBeUndefined(); // "NA" means no order yet
      expect(calls[0]?.url).toBe(
        'https://test-api.kashier.io/v3/payment/sessions/67ada35e9d5266001295b153/payment',
      );
      expect(calls[0]?.method).toBe('GET');
      expect(calls[0]?.headers).toMatchObject({
        authorization: 'test-secret-key',
      });
      expect(calls[0]?.headers).not.toHaveProperty('api-key');
    });

    it('reads PAID as SUCCEEDED with the paid amount and the Kashier order id', async () => {
      const { kashier } = kashierWith([
        sessionWith('PAID', {
          orderId: '9ad06b17-755b-4e21-9774-aff3e2726ac9',
        }),
      ]);

      const result = await kashier.getPaymentStatus(statusInput, CREDENTIALS);

      expect(result.status).toBe('SUCCEEDED');
      expect(result.paidAmount?.equals(Money.ofMinor(10000, 'EGP'))).toBe(true);
      expect(result.providerOrderId).toBe(
        '9ad06b17-755b-4e21-9774-aff3e2726ac9',
      );
    });

    it('leaves the paid amount out when it cannot be read (the payment then goes to review)', async () => {
      const { kashier } = kashierWith([sessionWith('PAID', { amount: 'abc' })]);

      const result = await kashier.getPaymentStatus(statusInput, CREDENTIALS);

      expect(result.status).toBe('SUCCEEDED');
      expect(result.paidAmount).toBeUndefined();
    });

    it('refuses a session that belongs to another order', async () => {
      const { kashier } = kashierWith([
        sessionWith('PAID', { merchantOrderId: 'other-order' }),
      ]);

      await expect(
        kashier.getPaymentStatus(statusInput, CREDENTIALS),
      ).rejects.toThrow(/different order/);
    });

    it('retries the GET once Kashier is back', async () => {
      const { kashier, calls } = kashierWith([
        { status: 503, body: {} },
        { status: 200, body: fixture('get-session-payment-response.json') },
      ]);

      await kashier.getPaymentStatus(statusInput, CREDENTIALS);

      expect(calls).toHaveLength(2);
    });

    it('treats a 404 as a non-retryable error', async () => {
      const { kashier } = kashierWith([
        { status: 404, body: fixture('get-session-by-id-404-response.json') },
      ]);

      await expect(
        kashier.getPaymentStatus(statusInput, CREDENTIALS),
      ).rejects.toMatchObject({
        retryable: false,
      });
    });
  });

  describe('session status mapping', () => {
    it.each([
      ['CREATED', 'PENDING'],
      ['OPENED', 'PENDING'],
      ['PENDING', 'PENDING'],
      ['AUTHORIZED', 'PENDING'],
      ['PAID', 'SUCCEEDED'],
      ['REFUND_PENDING', 'SUCCEEDED'],
      ['PARTIALLY_REFUNDED', 'SUCCEEDED'],
      ['REFUNDED', 'SUCCEEDED'],
      ['FAILED', 'FAILED'],
      ['REJECTED', 'FAILED'],
      ['EXPIRED', 'EXPIRED'],
      ['ABANDONED', 'CANCELLED'],
      ['VOIDED', 'CANCELLED'],
      ['REVERSED', 'CANCELLED'],
      ['SOMETHING_NEW', 'PENDING'],
    ])('maps %s to %s', (kashierStatus, ours) => {
      expect(mapKashierSessionStatus(kashierStatus)).toBe(ours);
    });

    it('knows every value of the documented SessionStatus enum', () => {
      const yaml = readFileSync(
        'test/fixtures/kashier/openapi-excerpt.yaml',
        'utf8',
      );
      const block = /SessionStatus:[\s\S]*?enum:\n((?:\s+- \w+\n)+)/.exec(yaml);
      expect(block).not.toBeNull();
      const documented = (block?.[1] ?? '')
        .split('\n')
        .map((line) => line.replace(/[\s-]/g, ''))
        .filter(Boolean);
      expect(documented.length).toBeGreaterThanOrEqual(14);
      expect([...KNOWN_KASHIER_SESSION_STATUSES].sort()).toEqual(
        [...documented].sort(),
      );
    });
  });
});
