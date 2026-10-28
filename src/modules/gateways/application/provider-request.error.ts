/**
 * A gateway call failed. "retryable" tells the caller whether trying again (or trying the
 * fallback connection) could help: timeouts, network errors and 5xx are retryable,
 * bad credentials or rejected input are not.
 * The message must never contain credentials or card data.
 */
export class ProviderRequestError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly retryable: boolean,
    readonly details: { httpStatus?: number; providerCode?: string } = {},
  ) {
    super(message);
    this.name = 'ProviderRequestError';
  }
}
