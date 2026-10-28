import { Injectable } from '@nestjs/common';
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
  KASHIER_CREDENTIAL_FIELDS,
  validateKashierCredentials,
} from './kashier-credentials.js';

/**
 * Kashier adapter (hosted Payment Sessions). Everything Kashier-specific lives in this folder.
 * Capabilities come from the Kashier docs: currencies are the OpenAPI enum for sessions,
 * refunds and partial refunds use PUT /v3/payment/refund/{orderId}, and connected accounts
 * are documented under "Connected accounts".
 */
@Injectable()
export class KashierPaymentProvider implements PaymentProviderPort {
  readonly name = 'kashier';

  capabilities(): ProviderCapabilities {
    return {
      refunds: true,
      partialRefunds: true,
      connectedAccounts: true,
      currencies: ['EGP', 'USD', 'GBP', 'EUR'],
      methods: ['card', 'wallet'],
      credentialFields: KASHIER_CREDENTIAL_FIELDS,
    };
  }

  validateCredentials(input: unknown): DecryptedCredentials {
    return validateKashierCredentials(input);
  }

  // The gateway calls are implemented in Phase 6.
  createCheckout(
    _input: CreateCheckoutInput,
    _credentials: DecryptedCredentials,
  ): Promise<CheckoutResult> {
    return Promise.reject(notYet());
  }

  getPaymentStatus(
    _input: StatusInput,
    _credentials: DecryptedCredentials,
  ): Promise<ProviderPaymentStatus> {
    return Promise.reject(notYet());
  }

  refund(
    _input: RefundInput,
    _credentials: DecryptedCredentials,
  ): Promise<ProviderRefundResult> {
    return Promise.reject(notYet());
  }

  verifyWebhook(
    _rawBody: Buffer,
    _headers: WebhookHeaders,
    _credentials: DecryptedCredentials,
  ): boolean {
    return false;
  }

  parseWebhook(_body: unknown): NormalizedProviderEvent {
    throw notYet();
  }
}

function notYet(): ProviderRequestError {
  return new ProviderRequestError('kashier', 'Not implemented yet', false);
}
