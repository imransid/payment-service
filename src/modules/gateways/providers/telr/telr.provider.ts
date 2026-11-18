import { Money } from '../../../../shared/domain/money.js';
import {
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
  HttpTransportError,
} from '../../../../shared/infrastructure/http/http-client.js';
import type {
  CheckoutResult,
  CreateCheckoutInput,
  DecryptedCredentials,
  NormalizedProviderEvent,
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
  TELR_CREDENTIAL_FIELDS,
  telrCredentials,
  validateTelrCredentials,
} from './telr-credentials.js';
import { parseTelrRefundResponse, telrRefundXml } from './telr-refund.js';
import { mapTelrOrderStatus } from './telr-status.js';
import {
  parseTelrAdvice,
  peekTelrCartId,
  sanitizeTelrAdvice,
  verifyTelrAdvice,
} from './telr-webhook.js';

// One host for test and live: test mode is the "test" flag on each order (docs.telr.com).
export const TELR_URLS = {
  order: 'https://secure.telr.com/gateway/order.json',
  remote: 'https://secure.telr.com/gateway/remote.xml',
};

// "cartid" and "description" are limited to 63 characters (reference/payment-page).
const MAX_TEXT = 63;

/**
 * Telr adapter (classic Hosted Payment Page). Everything Telr-specific lives in this folder.
 * Field names and statuses come from docs.telr.com (see docs/learning/phase-13-telr.md).
 * Telr reports errors with HTTP 200 and an "error" object, so the HTTP status alone is not enough.
 */
export class TelrPaymentProvider implements PaymentProviderPort {
  readonly name = 'telr';

  constructor(
    private readonly http: HttpClient,
    private readonly urls = TELR_URLS,
  ) {}

  capabilities(): ProviderCapabilities {
    return {
      refunds: true,
      partialRefunds: true,
      connectedAccounts: false,
      // reference/supported-currencies. Each store only allows what its bank accounts allow.
      currencies: [
        'AED',
        'BHD',
        'CAD',
        'EGP',
        'EUR',
        'IDR',
        'GBP',
        'JOD',
        'JPY',
        'KHR',
        'KWD',
        'MYR',
        'OMR',
        'PHP',
        'QAR',
        'SAR',
        'SGD',
        'THB',
        'USD',
        'VND',
        'INR',
      ],
      methods: ['card'],
      credentialFields: TELR_CREDENTIAL_FIELDS,
      // Telr has no expiry field: an order may stay payable after our checkout expired.
      enforcesCheckoutExpiry: false,
      webhook: {
        // The Transaction Advice URL is set once per store in Telr Merchant Admin.
        routing: 'per-account-url',
        // Telr retries anything but 200.
        duplicateStatus: 200,
        bodyFormats: ['form', 'json'],
      },
    };
  }

  validateCredentials(input: unknown): DecryptedCredentials {
    return validateTelrCredentials(input);
  }

  accountRef(credentials: DecryptedCredentials): string {
    return telrCredentials(credentials).storeId;
  }

  /** order.json "create": returns order.ref (kept as the session id) and the payment page URL. */
  async createCheckout(
    input: CreateCheckoutInput,
    credentials: DecryptedCredentials,
  ): Promise<CheckoutResult> {
    const creds = telrCredentials(credentials);
    const body = await this.callOrderApi('create the order', {
      json: {
        method: 'create',
        store: Number(creds.storeId),
        authkey: creds.authKey,
        framed: 0,
        order: {
          cartid: input.orderReference.slice(0, MAX_TEXT),
          test: input.mode === 'test' ? '1' : '0',
          amount: input.amount.toMajorString(),
          currency: input.amount.currency.code,
          description: (input.description?.trim() || 'Payment').slice(
            0,
            MAX_TEXT,
          ),
        },
        // Every outcome comes back to our return page, which asks Telr for the real status.
        return: {
          authorised: input.returnUrl,
          declined: input.returnUrl,
          cancelled: input.returnUrl,
        },
      },
    });
    const order = asRecord(body['order']);
    const ref = asString(order['ref']);
    const url = asString(order['url']);
    if (!ref || !url) {
      throw new ProviderRequestError(
        this.name,
        'Telr answered without an order ref or url',
        false,
      );
    }
    return {
      sessionId: ref,
      checkoutUrl: url,
      expiresAt: input.expiresAt,
      raw: body,
    };
  }

  /** order.json "check": the real state of the order. A read-only POST, so it may be retried. */
  async getPaymentStatus(
    input: StatusInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderPaymentStatus> {
    if (!input.sessionId) {
      throw new ProviderRequestError(
        this.name,
        'This attempt has no Telr order ref',
        false,
      );
    }
    const creds = telrCredentials(credentials);
    const body = await this.callOrderApi('check the order', {
      json: {
        method: 'check',
        store: Number(creds.storeId),
        authkey: creds.authKey,
        order: { ref: input.sessionId },
      },
      safeToRetry: true,
      retries: 1,
      // Telr waits for our answer to its advice, and the advice is checked inline.
      timeoutMs: 5_000,
    });
    const order = asRecord(body['order']);

    // Never apply an order that belongs to another cart.
    const cartId = asString(order['cartid']);
    if (cartId && cartId !== input.orderReference) {
      throw new ProviderRequestError(
        this.name,
        'Telr returned an order for a different cart',
        false,
      );
    }

    // The docs show the code as a number; accept it as text too.
    const code = asRecord(order['status'])['code'];
    const codeText =
      typeof code === 'number' || typeof code === 'string'
        ? String(code)
        : 'UNKNOWN';
    const status = mapTelrOrderStatus(codeText);
    return {
      status,
      providerStatus: codeText,
      paidAmount:
        status === 'SUCCEEDED'
          ? paidAmountOf(order, input.currency)
          : undefined,
      providerOrderId: asString(order['ref']),
      raw: body,
    };
  }

  /**
   * Remote API refund against the original transaction ref (recorded from the verified
   * Transaction Advice). Never retried. No answer or a 5xx: the outcome is unknown, so a
   * retryable error is thrown and the refund stays PENDING for an admin.
   */
  async refund(
    input: RefundInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderRefundResult> {
    const creds = telrCredentials(credentials);
    if (!creds.remoteKey) {
      throw new ProviderRequestError(
        this.name,
        'This Telr connection has no remoteKey (Remote API), so refund it in Telr Merchant Admin',
        false,
      );
    }
    if (!input.providerTransactionId) {
      throw new ProviderRequestError(
        this.name,
        'This payment has no Telr transaction ref (it comes with the Transaction Advice), so refund it in Telr Merchant Admin',
        false,
      );
    }
    let response: HttpResponse;
    try {
      response = await this.http.send({
        method: 'POST',
        url: this.urls.remote,
        headers: {
          'content-type': 'application/xml',
          accept: 'application/xml',
        },
        body: telrRefundXml({
          storeId: creds.storeId,
          remoteKey: creds.remoteKey,
          currency: input.amount.currency.code,
          amount: input.amount.toMajorString(),
          transactionRef: input.providerTransactionId,
          test: input.mode === 'test',
        }),
        timeoutMs: 30_000,
      });
    } catch (error) {
      if (error instanceof HttpTransportError) {
        throw new ProviderRequestError(
          this.name,
          `Telr did not answer the refund (${error.kind}); it may or may not have been made`,
          true,
        );
      }
      throw error;
    }
    if (response.status >= 500) {
      throw new ProviderRequestError(
        this.name,
        `Telr failed while refunding (HTTP ${response.status}); it may or may not have been made`,
        true,
        { httpStatus: response.status },
      );
    }
    if (response.status >= 400) {
      return {
        status: 'FAILED',
        failureCode: `TELR_HTTP_${response.status}`,
        failureMessage: `Telr refused the refund (HTTP ${response.status})`,
        raw: { httpStatus: response.status },
      };
    }
    return parseTelrRefundResponse(
      typeof response.body === 'string' ? response.body : '',
    );
  }

  verifyWebhook(
    rawBody: Buffer,
    _headers: WebhookHeaders,
    credentials: DecryptedCredentials,
  ): boolean {
    return verifyTelrAdvice(rawBody, telrCredentials(credentials));
  }

  parseWebhook(body: unknown): NormalizedProviderEvent {
    return parseTelrAdvice(body);
  }

  peekOrderReference(body: unknown): string | undefined {
    return peekTelrCartId(body);
  }

  sanitizeWebhookPayload(body: unknown): unknown {
    return sanitizeTelrAdvice(body);
  }

  /** Calls order.json and turns every failure into a ProviderRequestError with "retryable" set. */
  private async callOrderApi(
    action: string,
    request: Pick<
      HttpRequest,
      'json' | 'safeToRetry' | 'retries' | 'timeoutMs'
    >,
  ): Promise<Record<string, unknown>> {
    let response: HttpResponse;
    try {
      response = await this.http.send({
        method: 'POST',
        url: this.urls.order,
        ...request,
      });
    } catch (error) {
      if (error instanceof HttpTransportError) {
        throw new ProviderRequestError(
          this.name,
          `Telr did not answer while trying to ${action} (${error.kind})`,
          true,
        );
      }
      throw error;
    }
    if (response.status >= 400) {
      throw new ProviderRequestError(
        this.name,
        `Telr could not ${action} (HTTP ${response.status})`,
        response.status >= 500 || response.status === 429,
        { httpStatus: response.status },
      );
    }
    const body = asRecord(response.body);
    if (body['error'] !== undefined) {
      // Example: { "error": { "message": "E56:Duplicate transaction", "note": "Cart ID must be unique" } }
      const error = asRecord(body['error']);
      const message = asString(error['message']) ?? 'no details';
      const note = asString(error['note']);
      throw new ProviderRequestError(
        this.name,
        `Telr could not ${action}: ${note ? `${message} (${note})` : message}`.slice(
          0,
          200,
        ),
        false,
        { providerCode: message.split(':')[0] },
      );
    }
    return body;
  }
}

// The check answer's amount is a decimal string such as "150.00".
function paidAmountOf(
  order: Record<string, unknown>,
  expectedCurrency: string,
): Money | undefined {
  const amount = asString(order['amount']);
  try {
    return amount
      ? Money.fromMajorString(
          amount,
          asString(order['currency']) ?? expectedCurrency,
        )
      : undefined;
  } catch {
    // An amount we cannot read: leave it out, so the payment goes to review instead of succeeding.
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
