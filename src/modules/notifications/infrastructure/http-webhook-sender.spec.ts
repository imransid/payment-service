import type { AppConfig } from '../../../config/app-config.js';
import type { Clock } from '../../../shared/domain/clock.js';
import {
  type FetchFn,
  HttpClient,
} from '../../../shared/infrastructure/http/http-client.js';
import { verifyWebhookSignature } from '../application/webhook-signature.js';
import { HttpWebhookSender } from './http-webhook-sender.js';

const NOW = new Date('2026-10-28T10:00:00.000Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const BODY = '{"id":"evt_1","type":"payment.succeeded","data":{"amount":100}}';
const MESSAGE = {
  url: 'https://shop.example.com/hooks',
  signingSecret: 'whsec_test',
  eventId: 'evt_1',
  body: BODY,
};

function makeSender(fetchFn: FetchFn) {
  const clock: Clock = { now: () => NOW };
  const config = { outbox: { webhookTimeoutMs: 10_000 } } as AppConfig;
  return new HttpWebhookSender(new HttpClient(fetchFn), config, clock);
}

describe('HttpWebhookSender', () => {
  it('POSTs the exact body with a signature the client app can verify', async () => {
    const fetchFn = vi
      .fn<FetchFn>()
      .mockResolvedValue(new Response('ok', { status: 200 }));

    const result = await makeSender(fetchFn).send(MESSAGE);

    expect(result).toMatchObject({
      succeeded: true,
      responseStatus: 200,
      responseBody: 'ok',
      error: null,
    });
    const [url, init] = fetchFn.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(url).toBe('https://shop.example.com/hooks');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(BODY);
    expect(init.redirect).toBe('manual');
    expect(headers['content-type']).toBe('application/json');
    expect(headers['x-payment-event-id']).toBe('evt_1');
    expect(headers['x-payment-timestamp']).toBe(String(NOW_SECONDS));
    expect(headers['x-payment-signature']).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(
      verifyWebhookSignature({
        secret: 'whsec_test',
        rawBody: init.body as string,
        signature: headers['x-payment-signature'],
        timestamp: headers['x-payment-timestamp'],
        nowSeconds: NOW_SECONDS,
      }),
    ).toBe(true);
  });

  it('sends only once on a 5xx (the relay decides about retries)', async () => {
    const fetchFn = vi
      .fn<FetchFn>()
      .mockResolvedValue(new Response('boom', { status: 503 }));

    const result = await makeSender(fetchFn).send(MESSAGE);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      succeeded: false,
      responseStatus: 503,
      responseBody: 'boom',
      error: 'HTTP 503',
    });
  });

  it('treats a redirect as a failure and says why', async () => {
    const fetchFn = vi.fn<FetchFn>().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://elsewhere.example.com' },
      }),
    );

    const result = await makeSender(fetchFn).send(MESSAGE);

    expect(result).toMatchObject({
      succeeded: false,
      responseStatus: 302,
      error: 'HTTP 302: redirects are not followed, set the final URL',
    });
  });

  it('reports a timeout without a status', async () => {
    const fetchFn = vi
      .fn<FetchFn>()
      .mockRejectedValue(
        Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
      );

    const result = await makeSender(fetchFn).send(MESSAGE);

    expect(result).toMatchObject({
      succeeded: false,
      responseStatus: null,
      error: 'No answer from shop.example.com in time',
    });
  });

  it('keeps only the start of a long answer', async () => {
    const fetchFn = vi
      .fn<FetchFn>()
      .mockResolvedValue(new Response('x'.repeat(5000), { status: 200 }));

    const result = await makeSender(fetchFn).send(MESSAGE);

    expect(result.responseBody).toHaveLength(1000);
  });
});
