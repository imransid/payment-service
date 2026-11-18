import { type FetchFn, HttpClient, HttpTransportError } from './http-client.js';

function fakeFetch(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn: FetchFn = (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no more fake responses');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fn, calls };
}

const noSleep = () => Promise.resolve();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

describe('HttpClient', () => {
  it('sends JSON and parses the JSON answer', async () => {
    const { fn, calls } = fakeFetch([json(200, { ok: true })]);

    const response = await new HttpClient(fn, noSleep).send({
      method: 'POST',
      url: 'https://api.example.com/x',
      headers: { authorization: 'secret' },
      json: { a: 1 },
    });

    expect(response).toEqual({ status: 200, body: { ok: true } });
    expect(calls[0]?.init.body).toBe('{"a":1}');
    expect(calls[0]?.init.headers).toMatchObject({
      authorization: 'secret',
      'content-type': 'application/json',
    });
  });

  it('retries a GET after a 5xx and a network error, then succeeds', async () => {
    const { fn, calls } = fakeFetch([
      json(503, {}),
      new TypeError('fetch failed'),
      json(200, { ok: true }),
    ]);

    const response = await new HttpClient(fn, noSleep).send({
      method: 'GET',
      url: 'https://api.example.com/x',
    });

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(3);
  });

  it('never retries a POST', async () => {
    const { fn, calls } = fakeFetch([json(503, { error: 'down' })]);

    const response = await new HttpClient(fn, noSleep).send({
      method: 'POST',
      url: 'https://api.example.com/x',
      json: {},
    });

    expect(response.status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it('retries a POST marked safeToRetry (a read-only status check), with its own retry count', async () => {
    const { fn, calls } = fakeFetch([
      json(503, {}),
      json(200, { order: { status: { code: 1 } } }),
    ]);

    const response = await new HttpClient(fn, noSleep).send({
      method: 'POST',
      url: 'https://api.example.com/check',
      json: { method: 'check' },
      safeToRetry: true,
      retries: 1,
    });

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    // The same bytes are sent on the retry.
    expect(calls[1]?.init.body).toBe(calls[0]?.init.body);
  });

  it('turns a timeout into HttpTransportError(timeout) that names only the host', async () => {
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    const { fn } = fakeFetch([timeout]);

    const error = await new HttpClient(fn, noSleep)
      .send({
        method: 'POST',
        url: 'https://api.example.com/secret/path?token=x',
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpTransportError);
    expect((error as HttpTransportError).kind).toBe('timeout');
    expect((error as Error).message).toBe(
      'No answer from api.example.com in time',
    );
  });

  it('keeps non-JSON bodies as text', async () => {
    const { fn } = fakeFetch([new Response('Bad Gateway', { status: 502 })]);

    const response = await new HttpClient(fn, noSleep).send({
      method: 'GET',
      url: 'https://api.example.com/x',
      retries: 0,
    });

    expect(response).toEqual({ status: 502, body: 'Bad Gateway' });
  });
});
