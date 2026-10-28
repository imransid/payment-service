import { readFileSync } from 'node:fs';
import {
  kashierSignature,
  kashierSignaturePayload,
  parseKashierWebhook,
  strictEncode,
  verifyKashierSignature,
} from './kashier-webhook.js';

const fixture = (name: string) =>
  JSON.parse(readFileSync(`test/fixtures/kashier/${name}`, 'utf8')) as Record<
    string,
    unknown
  >;

// The known test vector from https://developers.kashier.io/docs/webhooks (also in docs/SPEC.md).
const VECTOR_KEY = '11111';
const VECTOR_PAYLOAD =
  'amount=1&channel=online%20%7C%20e-commerce&currency=EGP&kashierOrderId=9ad06b17-755b-4e21-9774-aff3e2726ac9&merchantOrderId=1653481557813&method=card&orderReference=TEST-ORD-38855&status=SUCCESS&transactionId=TX-249893963&transactionResponseCode=00';
const VECTOR_SIGNATURE =
  '9610477b2255b2a8ef84fd89adfaa5f1305ff9c20324205851890f1ea03109f4';

describe('Kashier webhook signature', () => {
  const data = fixture('webhook-signature-test-vector-data.json');
  const keys = data['signatureKeys'] as string[];
  const rawBody = (body: unknown) => Buffer.from(JSON.stringify(body));

  it('builds exactly the documented signed string from the documented data', () => {
    expect(kashierSignaturePayload(data, keys)).toBe(VECTOR_PAYLOAD);
  });

  it('produces the documented signature with key 11111', () => {
    expect(kashierSignature(VECTOR_PAYLOAD, VECTOR_KEY)).toBe(VECTOR_SIGNATURE);
  });

  it('accepts the documented webhook, with the hex in any case', () => {
    const body = rawBody({ event: 'pay', data });

    expect(verifyKashierSignature(body, VECTOR_SIGNATURE, VECTOR_KEY)).toBe(
      true,
    );
    expect(
      verifyKashierSignature(body, VECTOR_SIGNATURE.toUpperCase(), VECTOR_KEY),
    ).toBe(true);
  });

  it('sorts the keys itself, whatever order Kashier lists them in', () => {
    const shuffled = { ...data, signatureKeys: [...keys].reverse() };

    expect(
      verifyKashierSignature(
        rawBody({ event: 'pay', data: shuffled }),
        VECTOR_SIGNATURE,
        VECTOR_KEY,
      ),
    ).toBe(true);
  });

  it.each([
    ['a changed amount', { ...data, amount: 2 }],
    ['a changed status', { ...data, status: 'FAILURE' }],
    ['a changed order', { ...data, merchantOrderId: 'other' }],
  ])('rejects %s', (_label, changed) => {
    expect(
      verifyKashierSignature(
        rawBody({ event: 'pay', data: changed }),
        VECTOR_SIGNATURE,
        VECTOR_KEY,
      ),
    ).toBe(false);
  });

  it('rejects the wrong key, a missing or malformed header, and a body without signatureKeys', () => {
    const body = rawBody({ event: 'pay', data });

    expect(
      verifyKashierSignature(body, VECTOR_SIGNATURE, 'the-secret-key-instead'),
    ).toBe(false);
    expect(verifyKashierSignature(body, undefined, VECTOR_KEY)).toBe(false);
    expect(verifyKashierSignature(body, 'not-hex', VECTOR_KEY)).toBe(false);
    expect(
      verifyKashierSignature(
        rawBody({ event: 'pay', data: { ...data, signatureKeys: [] } }),
        VECTOR_SIGNATURE,
        VECTOR_KEY,
      ),
    ).toBe(false);
    expect(
      verifyKashierSignature(
        Buffer.from('not json'),
        VECTOR_SIGNATURE,
        VECTOR_KEY,
      ),
    ).toBe(false);
  });

  it('encodes values strictly, like the query-string package', () => {
    expect(strictEncode('online | e-commerce')).toBe(
      'online%20%7C%20e-commerce',
    );
    expect(strictEncode("a!b'c(d)e*f")).toBe('a%21b%27c%28d%29e%2Af');
  });
});

describe('parseKashierWebhook', () => {
  it('reads the documented pay webhook', () => {
    const event = parseKashierWebhook(fixture('webhook-pay-success.json'));
    const data = fixture('webhook-pay-success.json')['data'] as Record<
      string,
      unknown
    >;

    expect(event).toMatchObject({
      kind: 'payment',
      outcome: 'SUCCESS',
      eventType: 'pay',
      orderReference: data['merchantOrderId'],
      providerOrderId: data['kashierOrderId'],
      transactionId: data['transactionId'],
      dedupeKey: `kashier:${String(data['transactionId'])}:SUCCESS`,
    });
  });

  it('takes the outcome from data.status, never from the event name', () => {
    const body = fixture('webhook-pay-success.json');
    const failed = {
      ...body,
      data: { ...(body['data'] as object), status: 'FAILURE' },
    };

    expect(parseKashierWebhook(failed)).toMatchObject({
      eventType: 'pay',
      outcome: 'FAILURE',
    });
  });

  it('marks refund events and unknown statuses', () => {
    const body = fixture('webhook-pay-success.json');
    const refund = {
      event: 'partial_refund',
      data: { ...(body['data'] as object), status: 'ODD' },
    };

    expect(parseKashierWebhook(refund)).toMatchObject({
      kind: 'refund',
      outcome: 'UNKNOWN',
    });
  });

  it('refuses a webhook without a transaction id', () => {
    expect(() => parseKashierWebhook({ event: 'pay', data: {} })).toThrow(
      /transactionId/,
    );
  });
});
