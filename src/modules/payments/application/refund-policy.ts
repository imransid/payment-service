import { DomainError } from '../../../shared/domain/domain-error.js';
import type { ProviderCapabilities } from '../../gateways/application/payment-provider.port.js';

/**
 * Checked before a refund is reserved: can this gateway refund through its API at all, and in part?
 * A partial refund is any refund smaller than the original payment (also the rest after an earlier one).
 */
export function assertRefundSupported(
  capabilities: Pick<ProviderCapabilities, 'refunds' | 'partialRefunds'>,
  provider: string,
  isPartial: boolean,
): void {
  if (!capabilities.refunds) {
    throw new DomainError(
      'REFUND_NOT_SUPPORTED_BY_PROVIDER',
      `Refunds through the API are not supported for ${provider}. Refund in the gateway dashboard, then ask an admin to record it.`,
    );
  }
  if (isPartial && !capabilities.partialRefunds) {
    throw new DomainError(
      'PARTIAL_REFUND_NOT_SUPPORTED',
      `${provider} only supports refunding the full amount`,
    );
  }
}
