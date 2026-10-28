import { DomainError } from '../../../shared/domain/domain-error.js';
import type { PaymentProviderPort } from './payment-provider.port.js';

/** Checks connection settings against what the provider can do. Shared by create and update. */
export function assertSettingsFitProvider(
  provider: PaymentProviderPort,
  settings: {
    supportedCurrencies?: string[];
    supportsConnectedAccounts?: boolean;
  },
): void {
  const capabilities = provider.capabilities();
  const unsupported = (settings.supportedCurrencies ?? []).filter(
    (currency) => !capabilities.currencies.includes(currency),
  );
  if (unsupported.length > 0) {
    throw new DomainError(
      'CURRENCY_NOT_SUPPORTED_BY_PROVIDER',
      `${provider.name} does not support ${unsupported.join(', ')}. Supported: ${capabilities.currencies.join(', ')}`,
    );
  }
  if (settings.supportsConnectedAccounts && !capabilities.connectedAccounts) {
    throw new DomainError(
      'CONNECTED_ACCOUNTS_NOT_SUPPORTED_BY_PROVIDER',
      `${provider.name} does not support connected accounts`,
    );
  }
}

/** A safe summary for audit logs: everything except the credentials. */
export function auditView(connection: {
  id: string;
  clientAppId: string;
  provider: string;
  mode: string;
  label: string | null;
  isEnabled: boolean;
  priority: number;
  isFallback: boolean;
  supportedCurrencies: readonly string[];
  supportsConnectedAccounts: boolean;
}): Record<string, unknown> {
  return {
    id: connection.id,
    clientAppId: connection.clientAppId,
    provider: connection.provider,
    mode: connection.mode,
    label: connection.label,
    isEnabled: connection.isEnabled,
    priority: connection.priority,
    isFallback: connection.isFallback,
    supportedCurrencies: connection.supportedCurrencies,
    supportsConnectedAccounts: connection.supportsConnectedAccounts,
  };
}
