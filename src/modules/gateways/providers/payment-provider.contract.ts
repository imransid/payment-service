import { Currency } from '../../../shared/domain/currency.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { Money } from '../../../shared/domain/money.js';
import type { FetchFn } from '../../../shared/infrastructure/http/http-client.js';
import type {
  CreateCheckoutInput,
  PaymentProviderPort,
  RefundInput,
  StatusInput,
  WebhookHeaders,
} from '../application/payment-provider.port.js';
import { ProviderRequestError } from '../application/provider-request.error.js';

// The shared contract every gateway adapter must pass, whatever the gateway. Each adapter's
// spec calls describeProviderContract() with a harness that knows how its gateway answers.
// The rules come from how the core uses the port (docs/payments/provider-switch-plan.md, H.2):
// a rule broken here means checkout fallback, status sync, refunds or webhooks go wrong.
// Test code only: excluded from the build (tsconfig.build.json, "**/*.contract.ts").

/** One answer from the gateway's API: an HTTP status and a body (a JSON value, or raw text). */
export interface GatewayAnswer {
  status: number;
  body: unknown;
}

/** A webhook as the gateway would deliver it. */
export interface SignedWebhook {
  rawBody: Buffer;
  headers: WebhookHeaders;
  body: unknown;
}

export interface ProviderContractHarness {
  /** The adapter, with an HttpClient on top of this fetch (adapters without an API ignore it). */
  makeAdapter(fetch: FetchFn): PaymentProviderPort;
  /** Valid credentials, as an admin would enter them. */
  credentials: Record<string, string>;
  /** Fields an admin may leave out. */
  optionalCredentialFields?: readonly string[];
  /** Fields that are not secret (an account id). Every other value must never show in a message. */
  publicCredentialFields?: readonly string[];
  /** How the gateway's API answers. Leave out for an adapter that calls no API (the fake gateway). */
  api?: {
    /** A clear "no" to a new checkout (bad input or credentials). */
    createRefused: GatewayAnswer;
    /** The status answer for an order, as the gateway would send it. */
    status(input: {
      orderReference: string;
      outcome: 'paid' | 'unknown';
      amount: Money;
    }): GatewayAnswer;
    /** A clear "no" to a refund: no money moved. */
    refundRefused: GatewayAnswer;
  };
  /** Webhooks signed the way the gateway signs them. Leave out for a gateway that sends none. */
  webhooks?: {
    valid: SignedWebhook;
    /** Same signature, changed body. */
    tampered: SignedWebhook;
    /** Signed with another secret. */
    wrongSecret: SignedWebhook;
    /** No signature at all. */
    unsigned: SignedWebhook;
  };
}

const ORDER = 'contract-order-1';

export function describeProviderContract(
  name: string,
  harness: ProviderContractHarness,
): void {
  describe(`${name} adapter: shared provider contract`, () => {
    const adapterWith = (answers: Array<GatewayAnswer | Error> = []) => {
      const gateway = fakeGateway(answers);
      return {
        adapter: harness.makeAdapter(gateway.fetch),
        calls: gateway.calls,
      };
    };
    const credentialsFor = (adapter: PaymentProviderPort) =>
      adapter.validateCredentials(harness.credentials);
    const amountFor = (adapter: PaymentProviderPort) =>
      Money.ofMinor(10000, adapter.capabilities().currencies[0] ?? 'EGP');
    const secrets = Object.entries(harness.credentials)
      .filter(([field]) => !harness.publicCredentialFields?.includes(field))
      .map(([, value]) => value)
      .filter((value) => value.length > 0);
    const expectNoSecrets = (text: string | undefined) => {
      for (const secret of secrets) expect(text ?? '').not.toContain(secret);
    };

    it('uses its registry name', () => {
      expect(adapterWith().adapter.name).toBe(name);
    });

    describe('capabilities', () => {
      const capabilities = () => adapterWith().adapter.capabilities();

      it('lists ISO 4217 currencies', () => {
        const { currencies } = capabilities();
        expect(currencies.length).toBeGreaterThan(0);
        for (const code of currencies) {
          expect(() => Currency.of(code)).not.toThrow();
        }
      });

      it('offers partial refunds only together with refunds', () => {
        const { refunds, partialRefunds } = capabilities();
        if (partialRefunds) expect(refunds).toBe(true);
      });

      it('lists its credential fields and payment methods', () => {
        const { credentialFields, methods } = capabilities();
        expect(credentialFields.length).toBeGreaterThan(0);
        expect(methods.length).toBeGreaterThan(0);
      });

      it('declares a webhook profile the webhook route can serve', () => {
        const { adapter } = adapterWith();
        const { webhook, enforcesCheckoutExpiry } = adapter.capabilities();
        expect(typeof enforcesCheckoutExpiry).toBe('boolean');
        expect(['per-connection-url', 'per-account-url']).toContain(
          webhook.routing,
        );
        expect([200, 409]).toContain(webhook.duplicateStatus);
        expect(webhook.bodyFormats.length).toBeGreaterThan(0);
        for (const format of webhook.bodyFormats) {
          expect(['json', 'form']).toContain(format);
        }
        // Without a connection id in the URL, the order reference is the only way to the credentials.
        if (webhook.routing === 'per-account-url') {
          expect(typeof adapter.peekOrderReference).toBe('function');
        }
      });
    });

    describe('credentials', () => {
      const optional = harness.optionalCredentialFields ?? [];
      const required = Object.keys(harness.credentials).filter(
        (field) => !optional.includes(field),
      );

      it('accepts valid credentials and names the merchant account without a secret', () => {
        const { adapter } = adapterWith();
        const account = adapter.accountRef(credentialsFor(adapter));
        expect(typeof account).toBe('string');
        expect(account.length).toBeGreaterThan(0);
        expectNoSecrets(account);
      });

      if (required.length > 0) {
        it('refuses credentials with a required field missing, and never echoes a value', () => {
          const { adapter } = adapterWith();
          for (const field of required) {
            const rest = Object.fromEntries(
              Object.entries(harness.credentials).filter(
                ([key]) => key !== field,
              ),
            );
            const error = thrownBy(() => adapter.validateCredentials(rest));
            expect(error).toBeInstanceOf(DomainError);
            expect((error as DomainError).code).toBe('INVALID_CREDENTIALS');
            expectNoSecrets((error as DomainError).message);
          }
        });
      }

      it('refuses unknown fields, and never echoes a value', () => {
        const { adapter } = adapterWith();
        const error = thrownBy(() =>
          adapter.validateCredentials({
            ...harness.credentials,
            notACredentialField: 'contract-unknown-value',
          }),
        );
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_CREDENTIALS');
        expect((error as DomainError).message).not.toContain(
          'contract-unknown-value',
        );
        expectNoSecrets((error as DomainError).message);
      });
    });

    const api = harness.api;
    if (api) {
      describe('createCheckout', () => {
        const create = (answers: Array<GatewayAnswer | Error>) => {
          const { adapter, calls } = adapterWith(answers);
          const result = adapter.createCheckout(
            checkoutInput(amountFor(adapter)),
            credentialsFor(adapter),
          );
          return { result, calls };
        };

        it.each([
          ['a 5xx', { status: 503, body: { message: 'Service unavailable' } }],
          ['a 429', { status: 429, body: { message: 'Too many requests' } }],
          ['a timeout', timeoutError()],
        ])(
          'calls %s retryable (a fallback may help), and never retries the create itself',
          async (_label, answer) => {
            const { result, calls } = create([answer]);
            const error = await rejectionOf(result);
            expect(error).toBeInstanceOf(ProviderRequestError);
            expect((error as ProviderRequestError).retryable).toBe(true);
            expect(calls).toHaveLength(1);
            expectNoSecrets((error as Error).message);
          },
        );

        it('calls a clear refusal not retryable', async () => {
          const { result } = create([api.createRefused]);
          const error = await rejectionOf(result);
          expect(error).toBeInstanceOf(ProviderRequestError);
          expect((error as ProviderRequestError).retryable).toBe(false);
          expectNoSecrets((error as Error).message);
        });
      });

      describe('getPaymentStatus', () => {
        // We always ask about ORDER; the answer decides which order the gateway reports.
        const check = (answer: (amount: Money) => GatewayAnswer) => {
          const amount = amountFor(adapterWith().adapter);
          const { adapter } = adapterWith([answer(amount)]);
          return {
            amount,
            result: adapter.getPaymentStatus(
              statusInput(amount.currency.code),
              credentialsFor(adapter),
            ),
          };
        };

        it('reads a status it does not know as PENDING (never decides on it)', async () => {
          const { result } = check((amount) =>
            api.status({ orderReference: ORDER, outcome: 'unknown', amount }),
          );
          expect((await result).status).toBe('PENDING');
        });

        it('reports SUCCEEDED with the paid amount', async () => {
          const { result, amount } = check((paid) =>
            api.status({
              orderReference: ORDER,
              outcome: 'paid',
              amount: paid,
            }),
          );
          const status = await result;
          expect(status.status).toBe('SUCCEEDED');
          expect(status.paidAmount?.equals(amount)).toBe(true);
        });

        it('refuses an answer about another order', async () => {
          const { result } = check((amount) =>
            api.status({
              orderReference: 'someone-elses-order',
              outcome: 'paid',
              amount,
            }),
          );
          const error = await rejectionOf(result);
          expect(error).toBeInstanceOf(ProviderRequestError);
          expect((error as ProviderRequestError).retryable).toBe(false);
        });
      });

      describe('refund', () => {
        const refund = (answers: Array<GatewayAnswer | Error>) => {
          const { adapter, calls } = adapterWith(answers);
          const result = adapter.refund(
            refundInput(amountFor(adapter)),
            credentialsFor(adapter),
          );
          return { result, calls };
        };

        it('reports a clear refusal as FAILED (no money moved)', async () => {
          const { result, calls } = refund([api.refundRefused]);
          const answer = await result;
          expect(answer.status).toBe('FAILED');
          expect(calls).toHaveLength(1);
          expectNoSecrets(answer.failureMessage);
        });

        it.each([
          ['a 5xx', { status: 502, body: { message: 'Bad gateway' } }],
          ['a timeout', timeoutError()],
        ])(
          'throws retryable after %s (outcome unknown), and never retries the refund',
          async (_label, answer) => {
            const { result, calls } = refund([answer]);
            const error = await rejectionOf(result);
            expect(error).toBeInstanceOf(ProviderRequestError);
            expect((error as ProviderRequestError).retryable).toBe(true);
            expect(calls).toHaveLength(1);
            expectNoSecrets((error as Error).message);
          },
        );
      });
    }

    describe('webhooks', () => {
      const webhooks = harness.webhooks;
      const verify = (webhook: SignedWebhook) => {
        const { adapter } = adapterWith();
        return adapter.verifyWebhook(
          webhook.rawBody,
          webhook.headers,
          credentialsFor(adapter),
        );
      };

      if (!webhooks) {
        it('accepts no webhook at all (this gateway sends none)', () => {
          expect(
            verify({ rawBody: Buffer.from('{}'), headers: {}, body: {} }),
          ).toBe(false);
        });
        return;
      }

      it('accepts a correctly signed webhook', () => {
        expect(verify(webhooks.valid)).toBe(true);
      });

      it.each([
        ['a changed body', webhooks.tampered],
        ['another secret', webhooks.wrongSecret],
        ['no signature', webhooks.unsigned],
      ])('refuses a webhook with %s', (_label, webhook) => {
        expect(verify(webhook)).toBe(false);
      });

      it(`builds dedupe keys that start with "${name}:"`, () => {
        const { adapter } = adapterWith();
        expect(adapter.parseWebhook(webhooks.valid.body).dedupeKey).toMatch(
          new RegExp(`^${name}:`),
        );
      });
    });
  });
}

/** A gateway that answers in order and counts the calls; an extra call fails loudly. */
function fakeGateway(answers: Array<GatewayAnswer | Error>) {
  const queue = [...answers];
  const calls: string[] = [];
  const fetch: FetchFn = (url) => {
    calls.push(url);
    const next = queue.shift();
    if (!next) {
      return Promise.reject(new Error('Unexpected extra call to the gateway'));
    }
    if (next instanceof Error) return Promise.reject(next);
    const text =
      typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
    return Promise.resolve(new Response(text, { status: next.status }));
  };
  return { fetch, calls };
}

/** What fetch throws when AbortSignal.timeout fires. */
function timeoutError(): Error {
  const error = new Error('The operation was aborted due to timeout');
  error.name = 'TimeoutError';
  return error;
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected an error, but none was thrown');
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected a rejection, but the call succeeded');
}

function checkoutInput(amount: Money): CreateCheckoutInput {
  return {
    mode: 'test',
    orderReference: ORDER,
    amount,
    description: 'Contract test',
    customer: { email: 'customer@example.com', reference: 'cust-1' },
    language: 'en',
    returnUrl: `https://payments.example.com/v1/checkout/return/${ORDER}`,
    webhookUrl: 'https://payments.example.com/v1/webhooks/contract/conn-1',
    expiresAt: new Date('2030-01-01T00:00:00.000Z'),
  };
}

function statusInput(currency: string): StatusInput {
  return {
    mode: 'test',
    sessionId: 'contract-session-1',
    orderReference: ORDER,
    currency,
  };
}

function refundInput(amount: Money): RefundInput {
  return {
    mode: 'test',
    refundId: 'contract-refund-1',
    providerOrderId: 'contract-provider-order-1',
    providerTransactionId: 'contract-provider-transaction-1',
    amount,
    reason: 'Contract test',
  };
}
