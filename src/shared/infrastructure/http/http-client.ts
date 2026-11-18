export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  url: string;
  headers?: Record<string, string>;
  /** Sent as JSON. */
  json?: unknown;
  /** Sent exactly as given (for signed payloads, where the bytes must not change). */
  body?: string;
  /** Default true. Webhooks to client apps use false: a 3xx then counts as a failure. */
  followRedirects?: boolean;
  /** Default 15 seconds. */
  timeoutMs?: number;
  /**
   * Extra tries on network errors and 5xx (default 2), for GET and for calls marked safeToRetry.
   * Other calls are never retried.
   */
  retries?: number;
  /**
   * Retry this call like a GET. Only for calls that change nothing at the gateway, such as a
   * status check some gateways (Telr) expose as a POST. Default false.
   */
  safeToRetry?: boolean;
}

export interface HttpResponse {
  status: number;
  /** Parsed JSON, or the raw text when the body is not JSON. */
  body: unknown;
}

/** The request never got an HTTP answer (timeout or network error). */
export class HttpTransportError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'network',
  ) {
    super(message);
    this.name = 'HttpTransportError';
  }
}

/**
 * One small wrapper around native fetch for every outgoing call (gateways, client webhooks).
 * - Every call has a timeout, so a slow gateway cannot hang a request forever.
 * - Only GET (or a read-only call marked safeToRetry) is retried: retrying a POST could, for
 *   example, create a second checkout session.
 * - fetch and sleep are injected, so tests run instantly with a fake fetch.
 */
export class HttpClient {
  constructor(
    private readonly fetchFn: FetchFn = (url, init) => fetch(url, init),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async send(request: HttpRequest): Promise<HttpResponse> {
    const retryable = request.method === 'GET' || request.safeToRetry === true;
    const tries = retryable ? 1 + (request.retries ?? 2) : 1;
    for (let attempt = 1; ; attempt++) {
      const isLastTry = attempt >= tries;
      try {
        const response = await this.fetchFn(request.url, {
          method: request.method,
          headers: {
            accept: 'application/json',
            ...(request.json !== undefined || request.body !== undefined
              ? { 'content-type': 'application/json' }
              : {}),
            ...request.headers,
          },
          body:
            request.body ??
            (request.json !== undefined
              ? JSON.stringify(request.json)
              : undefined),
          redirect: request.followRedirects === false ? 'manual' : 'follow',
          signal: AbortSignal.timeout(request.timeoutMs ?? 15_000),
        });
        const text = await response.text();
        if (response.status >= 500 && !isLastTry) {
          await this.sleep(backoff(attempt));
          continue;
        }
        return { status: response.status, body: parseBody(text) };
      } catch (error) {
        if (!isLastTry) {
          await this.sleep(backoff(attempt));
          continue;
        }
        const timedOut =
          error instanceof Error &&
          (error.name === 'TimeoutError' || error.name === 'AbortError');
        throw new HttpTransportError(
          timedOut
            ? `No answer from ${hostOf(request.url)} in time`
            : `Could not reach ${hostOf(request.url)}`,
          timedOut ? 'timeout' : 'network',
        );
      }
    }
  }
}

function backoff(attempt: number): number {
  return 200 * 2 ** (attempt - 1);
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// Error messages name the host only, never the full URL (it can carry ids or tokens).
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the remote server';
  }
}
