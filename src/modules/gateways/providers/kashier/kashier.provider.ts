import { Money } from '../../../../shared/domain/money.js';
import {
  type HttpClient,
  type HttpResponse,
  HttpTransportError,
} from '../../../../shared/infrastructure/http/http-client.js';
import { maskCardNumbersInText } from '../../../../shared/infrastructure/logger/card-number-mask.js';
import type {
  CheckoutResult,
  CreateCheckoutInput,
  DecryptedCredentials,
  NormalizedProviderEvent,
  PaymentMode,
  PaymentProviderPort,
  ProviderCapabilities,
  ProviderPaymentStatus,
  ProviderRefundResult,
  RefundInput,
  StatusInput,
  WebhookHeaders,
} from '../../application/payment-provider.port.js';
import { ProviderRequestError } from '../../application/provider-request.error.js';
import {
  KASHIER_CREDENTIAL_FIELDS,
  type KashierCredentials,
  kashierCredentials,
  validateKashierCredentials,
} from './kashier-credentials.js';
import {
  kashierRefundBody,
  parseKashierRefundResponse,
} from './kashier-refund.js';
import { mapKashierSessionStatus } from './kashier-status.js';
import {
  KASHIER_SIGNATURE_HEADER,
  parseKashierWebhook,
  verifyKashierSignature,
} from './kashier-webhook.js';

// Hosts from https://developers.kashier.io/docs/get-started/going-live:
// "Dashboard / management API (sessions, ...) | test-api.kashier.io | api.kashier.io".
export const KASHIER_BASE_URLS: Record<PaymentMode, string> = {
  test: 'https://test-api.kashier.io',
  live: 'https://api.kashier.io',
};

// "maxFailureAttempts" is required by the session API. 3 lets a customer retry a declined card
// a couple of times on the same checkout page before the session fails.
const MAX_FAILURE_ATTEMPTS = 3;
// The API says the description "must be less than 120 characters".
const MAX_DESCRIPTION = 119;

/**
 * Kashier adapter (hosted Payment Sessions). Everything Kashier-specific lives in this folder.
 * Field names, paths and statuses come from the Kashier docs; see docs/learning/phase-06-kashier.md
 * for each one and its source. Credentials are used for the call only and never logged.
 */
export class KashierPaymentProvider implements PaymentProviderPort {
  readonly name = 'kashier';

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrls: Record<PaymentMode, string> = KASHIER_BASE_URLS,
  ) {}

  capabilities(): ProviderCapabilities {
    return {
      refunds: true,
      partialRefunds: true,
      connectedAccounts: true,
      currencies: ['EGP', 'USD', 'GBP', 'EUR'],
      methods: ['card', 'wallet'],
      credentialFields: KASHIER_CREDENTIAL_FIELDS,
      // Kashier receives our expireAt and closes the session then.
      enforcesCheckoutExpiry: true,
      webhook: {
        // serverWebhook is sent per session, so the URL carries our connection id.
        routing: 'per-connection-url',
        // Kashier counts 200 and 409 as received; 409 tells it the event was a duplicate.
        duplicateStatus: 409,
        bodyFormats: ['json'],
      },
    };
  }

  validateCredentials(input: unknown): DecryptedCredentials {
    return validateKashierCredentials(input);
  }

  accountRef(credentials: DecryptedCredentials): string {
    return kashierCredentials(credentials).merchantId;
  }

  /** POST /v3/payment/sessions: creates a hosted checkout and returns its sessionUrl. */
  async createCheckout(
    input: CreateCheckoutInput,
    credentials: DecryptedCredentials,
  ): Promise<CheckoutResult> {
    const creds = kashierCredentials(credentials);
    const body: Record<string, unknown> = {
      expireAt: input.expiresAt.toISOString(),
      maxFailureAttempts: MAX_FAILURE_ATTEMPTS,
      amount: input.amount.toMajorString(),
      currency: input.amount.currency.code,
      order: input.orderReference,
      merchantId: creds.merchantId,
      merchantRedirect: input.returnUrl,
      type: 'one-time',
      display: input.language,
      customer: {
        email: input.customer.email,
        reference: input.customer.reference,
      },
      allowedMethods: 'card,wallet',
    };
    if (input.description) {
      body['description'] = input.description.slice(0, MAX_DESCRIPTION);
    }
    // Kashier needs a public URL it can reach; a localhost URL would only make it retry in vain.
    if (input.webhookUrl.startsWith('https://')) {
      body['serverWebhook'] = input.webhookUrl;
    }
    if (input.connectedAccountRef) {
      // Shape from the Connected accounts guide: { "connectedAccount": { "merchantId": "MID-..." } }.
      body['connectedAccount'] = { merchantId: input.connectedAccountRef };
    }

    const response = await this.call(
      {
        method: 'POST',
        url: `${this.baseUrls[input.mode]}/v3/payment/sessions`,
        headers: authHeaders(creds, true),
        json: body,
      },
      'create the payment session',
    );
    const result = asRecord(response.body);
    const sessionId = asString(result['_id']);
    const checkoutUrl = asString(result['sessionUrl']);
    if (!sessionId || !checkoutUrl) {
      throw new ProviderRequestError(
        this.name,
        'Kashier answered without a session id or sessionUrl',
        false,
        { httpStatus: response.status },
      );
    }
    return { sessionId, checkoutUrl, expiresAt: input.expiresAt, raw: result };
  }

  /** GET /v3/payment/sessions/{sessionId}/payment: the real state of the session. */
  async getPaymentStatus(
    input: StatusInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderPaymentStatus> {
    if (!input.sessionId) {
      throw new ProviderRequestError(
        this.name,
        'This attempt has no Kashier session id',
        false,
      );
    }
    const creds = kashierCredentials(credentials);
    const response = await this.call(
      {
        method: 'GET',
        url: `${this.baseUrls[input.mode]}/v3/payment/sessions/${encodeURIComponent(input.sessionId)}/payment`,
        headers: authHeaders(creds, false),
        // Webhooks wait for this check and Kashier gives up after 30 s: at most 2 tries of 8 s.
        timeoutMs: 8_000,
        retries: 1,
      },
      'read the payment session',
    );
    const envelope = asRecord(response.body);
    const data = asRecord(envelope['data']);
    const providerStatus = asString(data['status']) ?? 'UNKNOWN';

    // Never apply a session that belongs to another order.
    const merchantOrderId = asString(data['merchantOrderId']);
    if (merchantOrderId && merchantOrderId !== input.orderReference) {
      throw new ProviderRequestError(
        this.name,
        'Kashier returned a session for a different order',
        false,
      );
    }

    const status = mapKashierSessionStatus(providerStatus);
    const orderId = asString(data['orderId']);
    return {
      status,
      providerStatus,
      paidAmount:
        status === 'SUCCEEDED' ? paidAmountOf(data, input.currency) : undefined,
      providerOrderId: orderId && orderId !== 'NA' ? orderId : undefined,
      raw: envelope,
    };
  }

  /**
   * PUT /v3/payment/refund/{orderId} (OpenAPI refundOrder): refunds all or part of a paid order.
   * The path takes the Kashier order id, not our reference or the session id. Authorization only
   * (no api-key); the secret key's role needs the refund permission.
   * - 2xx: read the answer (SUCCEEDED, FAILED or PENDING).
   * - 4xx: Kashier refused, no money moved: FAILED with Kashier's message.
   * - 5xx or no answer: the refund may or may not have happened, so a retryable error is thrown
   *   and the refund stays PENDING for an admin to check. Never retried here.
   */
  async refund(
    input: RefundInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderRefundResult> {
    if (!input.providerOrderId) {
      throw new ProviderRequestError(
        this.name,
        'This payment has no Kashier order id, so it cannot be refunded through the API',
        false,
      );
    }
    const creds = kashierCredentials(credentials);
    let response: HttpResponse;
    try {
      response = await this.http.send({
        method: 'PUT',
        url: `${this.baseUrls[input.mode]}/v3/payment/refund/${encodeURIComponent(input.providerOrderId)}`,
        headers: authHeaders(creds, false),
        json: kashierRefundBody(input.amount, input.reason),
        timeoutMs: 30_000,
      });
    } catch (error) {
      if (error instanceof HttpTransportError) {
        throw new ProviderRequestError(
          this.name,
          `Kashier did not answer the refund (${error.kind}); it may or may not have been made`,
          true,
        );
      }
      throw error;
    }
    if (response.status >= 500) {
      throw new ProviderRequestError(
        this.name,
        `Kashier failed while refunding (HTTP ${response.status}); it may or may not have been made`,
        true,
        { httpStatus: response.status },
      );
    }
    if (response.status >= 400) {
      return {
        status: 'FAILED',
        failureCode: `KASHIER_HTTP_${response.status}`,
        failureMessage:
          response.status === 401
            ? 'Kashier refused the secret key for refunds (HTTP 401): its role needs the refund permission'
            : `Kashier refused the refund (HTTP ${response.status}): ${safeErrorMessage(response.body)}`,
        raw: { httpStatus: response.status },
      };
    }
    return parseKashierRefundResponse(response.body);
  }

  /** HMAC-SHA256 of the signed fields with the Payment API Key, against x-kashier-signature. */
  verifyWebhook(
    rawBody: Buffer,
    headers: WebhookHeaders,
    credentials: DecryptedCredentials,
  ): boolean {
    return verifyKashierSignature(
      rawBody,
      headers[KASHIER_SIGNATURE_HEADER],
      kashierCredentials(credentials).apiKey,
    );
  }

  parseWebhook(body: unknown): NormalizedProviderEvent {
    return parseKashierWebhook(body);
  }

  /** Sends the request and turns every failure into a ProviderRequestError with "retryable" set. */
  private async call(
    request: Parameters<HttpClient['send']>[0],
    action: string,
  ): Promise<HttpResponse> {
    let response: HttpResponse;
    try {
      response = await this.http.send(request);
    } catch (error) {
      if (error instanceof HttpTransportError) {
        throw new ProviderRequestError(
          this.name,
          `Kashier did not answer while trying to ${action} (${error.kind})`,
          true,
        );
      }
      throw error;
    }
    if (response.status >= 400) {
      throw new ProviderRequestError(
        this.name,
        `Kashier could not ${action} (HTTP ${response.status}): ${safeErrorMessage(response.body)}`,
        response.status >= 500 || response.status === 429,
        { httpStatus: response.status },
      );
    }
    return response;
  }
}

// Docs: "Authorization: <secret key>" (raw value, not "Bearer") on every call, plus
// "api-key: <Payment API Key>" when creating a session.
function authHeaders(
  creds: KashierCredentials,
  withApiKey: boolean,
): Record<string, string> {
  return withApiKey
    ? { authorization: creds.secretKey, 'api-key': creds.apiKey }
    : { authorization: creds.secretKey };
}

// The session payment "amount" is a decimal string such as "100.00" (OpenAPI PaymentSessionDetails).
function paidAmountOf(
  data: Record<string, unknown>,
  expectedCurrency: string,
): Money | undefined {
  const amount = data['amount'];
  const currency = asString(data['currency']) ?? expectedCurrency;
  try {
    if (typeof amount === 'string')
      return Money.fromMajorString(amount, currency);
    if (typeof amount === 'number')
      return Money.fromMajorString(String(amount), currency);
  } catch {
    // An amount we cannot read: leave it out, so the payment goes to review instead of succeeding.
  }
  return undefined;
}

// Kashier errors come in several shapes (docs: "Error responses"). Pick a human message,
// keep it short, and mask anything that looks like a card number.
function safeErrorMessage(body: unknown): string {
  const record = asRecord(body);
  const error = record['error'];
  const candidates = [
    asString(asRecord(record['messages'])['en']),
    asString(record['message']),
    asString(asRecord(error)['cause']),
    asString(error),
    typeof body === 'string' ? body : undefined,
  ];
  const message =
    candidates.find((candidate) => candidate && candidate.trim()) ??
    'no details';
  return maskCardNumbersInText(message).slice(0, 200);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
