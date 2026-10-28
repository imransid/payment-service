import { createHmac } from 'node:crypto';
import { signWebhook, verifyWebhookSignature } from './webhook-signature.js';

const SECRET = 'whsec_test_secret';
const BODY = '{"id":"evt_1","type":"payment.succeeded"}';
const NOW = 1_793_000_000;

describe('outbound webhook signature', () => {
  it('signs "timestamp.body" with HMAC-SHA256 and a v1= prefix', () => {
    const expected = createHmac('sha256', SECRET)
      .update(`${NOW}.${BODY}`)
      .digest('hex');

    expect(signWebhook(SECRET, NOW, BODY)).toBe(`v1=${expected}`);
  });

  it('verifies a fresh, untouched webhook', () => {
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: BODY,
        signature: signWebhook(SECRET, NOW, BODY),
        timestamp: String(NOW),
        nowSeconds: NOW + 10,
      }),
    ).toBe(true);
  });

  it.each([
    ['a changed body', { rawBody: `${BODY} ` }],
    ['another secret', { secret: 'whsec_other' }],
    [
      'a changed timestamp (replay with a fresh time)',
      { timestamp: String(NOW + 1) },
    ],
    ['a missing signature', { signature: undefined }],
    ['a non-number timestamp', { timestamp: 'yesterday' }],
  ])('rejects %s', (_label, change) => {
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: BODY,
        signature: signWebhook(SECRET, NOW, BODY),
        timestamp: String(NOW),
        nowSeconds: NOW,
        ...change,
      }),
    ).toBe(false);
  });

  it('rejects a webhook older than the tolerance (replay protection)', () => {
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: BODY,
        signature: signWebhook(SECRET, NOW, BODY),
        timestamp: String(NOW),
        nowSeconds: NOW + 301,
      }),
    ).toBe(false);
  });
});
