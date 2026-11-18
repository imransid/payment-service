import type { Money } from '../../../shared/domain/money.js';

// The contract every gateway adapter fulfils. Adding a gateway means writing one class that
// implements PaymentProviderPort and registering it in gateways.module.ts. Nothing else changes:
// the domain and the client apps only ever see the normalized types below.

export type PaymentMode = 'test' | 'live';

/**
 * Our own payment status vocabulary. Provider-specific statuses never leave the adapter.
 * ON_HOLD: authorised but held for manual review at the gateway. Not paid, not failed.
 */
export type NormalizedPaymentStatus =
  'PENDING' | 'ON_HOLD' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

/** How a gateway delivers webhooks. Read by the webhook route and the webhook URL helper. */
export interface WebhookProfile {
  /**
   * 'per-connection-url': we hand the gateway a URL with our connection id (Kashier serverWebhook).
   * 'per-account-url': one URL per merchant account, set in the gateway's dashboard. The
   * connection is then found from the order reference in the body (peekOrderReference).
   */
  routing: 'per-connection-url' | 'per-account-url';
  /** HTTP status for a duplicate delivery. Kashier accepts 409 as "received"; others need 200. */
  duplicateStatus: 200 | 409;
  /** Body encodings the webhook route must accept for this gateway. */
  bodyFormats: readonly ('json' | 'form')[];
}

export interface ProviderCapabilities {
  refunds: boolean;
  partialRefunds: boolean;
  /** Marketplace payments to a connected (sub) merchant account. */
  connectedAccounts: boolean;
  /** ISO 4217 codes the gateway accepts. */
  currencies: readonly string[];
  /** Payment methods offered on the hosted checkout, for example card and wallet. */
  methods: readonly string[];
  /** Credential fields an admin must provide when adding a connection. */
  credentialFields: readonly string[];
  /** true when the gateway closes the checkout at our expiresAt (Kashier expireAt). */
  enforcesCheckoutExpiry: boolean;
  webhook: WebhookProfile;
}

/** Credentials after decryption. They exist only during one adapter call and are never logged. */
export type DecryptedCredentials = Readonly<Record<string, string>>;

export interface CheckoutCustomer {
  email: string;
  reference: string;
  name?: string;
  phone?: string;
}

export interface CreateCheckoutInput {
  mode: PaymentMode;
  /** Our order reference for this attempt. Unique per attempt (gateways reject reused ones). */
  orderReference: string;
  amount: Money;
  description?: string;
  customer: CheckoutCustomer;
  language: 'en' | 'ar';
  /** Where the gateway sends the customer after checkout: our checkout return endpoint. */
  returnUrl: string;
  /** Where the gateway posts webhooks for this payment. */
  webhookUrl: string;
  expiresAt: Date;
  /** Marketplace: the seller's account at the gateway (for example a connected account id). */
  connectedAccountRef?: string;
}

export interface CheckoutResult {
  sessionId: string;
  checkoutUrl: string;
  expiresAt: Date;
  /** The gateway's response, without secrets. Stored for debugging. */
  raw: Record<string, unknown>;
}

export interface StatusInput {
  mode: PaymentMode;
  sessionId: string | null;
  orderReference: string;
  /** The payment currency, used to read amounts the gateway sends as decimal strings. */
  currency: string;
}

export interface ProviderPaymentStatus {
  status: NormalizedPaymentStatus;
  /** The gateway's own status word, kept for logs and debugging. */
  providerStatus: string;
  /** What the gateway says was paid. Required for SUCCEEDED, checked against the payment. */
  paidAmount?: Money;
  providerOrderId?: string;
  providerTransactionId?: string;
  raw: Record<string, unknown>;
}

export interface RefundInput {
  mode: PaymentMode;
  /** Our refund id, for logs and gateway-side references. */
  refundId: string;
  providerOrderId: string | null;
  providerTransactionId: string | null;
  amount: Money;
  reason?: string;
}

/**
 * What the gateway said about a refund. PENDING: accepted but not finished (an admin settles it
 * after checking the gateway). Errors where the outcome is unknown (timeout, 5xx) are thrown
 * as retryable ProviderRequestErrors instead, because the refund may or may not have happened.
 */
export interface ProviderRefundResult {
  status: 'SUCCEEDED' | 'PENDING' | 'FAILED';
  providerRefundId?: string;
  failureCode?: string;
  failureMessage?: string;
  raw: Record<string, unknown>;
}

export type WebhookHeaders = Readonly<Record<string, string | undefined>>;

/** A gateway webhook in our own words. */
export interface NormalizedProviderEvent {
  kind: 'payment' | 'refund' | 'other';
  /** The outcome the gateway reports. Never decide anything from the event name alone. */
  outcome: 'SUCCESS' | 'FAILURE' | 'PENDING' | 'UNKNOWN';
  eventType: string;
  /** Our attempt's order reference, as sent when the checkout was created. */
  orderReference?: string;
  providerOrderId?: string;
  transactionId?: string;
  /** provider:transactionId:outcome. Two deliveries of the same news share it. */
  dedupeKey: string;
  /**
   * The gateway's id of the paying transaction, from a VERIFIED webhook. Only set by adapters
   * whose status API does not return it. Recorded on the attempt, because refunds need it.
   */
  paymentTransactionRef?: string;
  raw: Record<string, unknown>;
}

export interface PaymentProviderPort {
  readonly name: string;
  capabilities(): ProviderCapabilities;
  /** Checks admin input and returns clean credentials. Throws DomainError INVALID_CREDENTIALS. */
  validateCredentials(input: unknown): DecryptedCredentials;
  createCheckout(
    input: CreateCheckoutInput,
    credentials: DecryptedCredentials,
  ): Promise<CheckoutResult>;
  getPaymentStatus(
    input: StatusInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderPaymentStatus>;
  refund(
    input: RefundInput,
    credentials: DecryptedCredentials,
  ): Promise<ProviderRefundResult>;
  verifyWebhook(
    rawBody: Buffer,
    headers: WebhookHeaders,
    credentials: DecryptedCredentials,
  ): boolean;
  parseWebhook(body: unknown): NormalizedProviderEvent;
  /**
   * The merchant account these credentials belong to (Kashier merchantId). Not secret.
   * Used to refuse swapping a connection's credentials to another merchant account.
   */
  accountRef(credentials: DecryptedCredentials): string;
  /**
   * Untrusted look at our order reference in a webhook body, BEFORE the signature check. Only used
   * to find the connection whose credentials then verify it. Required for 'per-account-url'.
   */
  peekOrderReference?(body: unknown): string | undefined;
  /** Drops personal data we do not need before the raw webhook is stored. */
  sanitizeWebhookPayload?(body: unknown): unknown;
}
