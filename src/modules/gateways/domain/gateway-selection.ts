import { DomainError } from '../../../shared/domain/domain-error.js';

/** What the selection rules need to know about a gateway connection. */
export interface SelectableConnection {
  id: string;
  provider: string;
  mode: 'test' | 'live';
  isEnabled: boolean;
  /** Lower number is tried first. */
  priority: number;
  isFallback: boolean;
  supportedCurrencies: readonly string[];
  supportsConnectedAccounts: boolean;
  createdAt: Date;
}

export interface SelectionCriteria {
  /** The mode of the API key that made the request. */
  mode: 'test' | 'live';
  currency: string;
  /** Set when the client app asked for a specific provider. */
  requestedProvider?: string;
  /** True when the payment has a payee with a gateway account (marketplace). */
  needsConnectedAccount: boolean;
  /** Providers usable now: an adapter exists in this deployment and it is not switched off. */
  knownProviders: ReadonlySet<string>;
}

/**
 * Picks the gateway connections to try for a payment, in order.
 * The first one is the primary; the rest are fallbacks, tried only if the one before
 * fails with a retryable error.
 *
 * Rules (spec section 6):
 * - Only enabled connections of the API key's mode, with an adapter available.
 * - A requested provider limits the choice to that provider's connections (no switching to another gateway).
 * - The connection must support the currency.
 * - A marketplace payment needs a connection with connected accounts switched on.
 * - Lowest priority number first; later connections are used only if marked as fallback.
 */
export function selectGatewayConnections<T extends SelectableConnection>(
  connections: readonly T[],
  criteria: SelectionCriteria,
): T[] {
  let pool = connections.filter(
    (connection) =>
      connection.isEnabled &&
      connection.mode === criteria.mode &&
      criteria.knownProviders.has(connection.provider),
  );

  if (criteria.requestedProvider) {
    pool = pool.filter(
      (connection) => connection.provider === criteria.requestedProvider,
    );
    if (pool.length === 0) {
      throw new DomainError(
        'PROVIDER_NOT_AVAILABLE',
        `No enabled ${criteria.mode} connection for provider "${criteria.requestedProvider}"`,
      );
    }
  }

  pool = pool.filter((connection) =>
    connection.supportedCurrencies.includes(criteria.currency),
  );
  if (pool.length === 0) {
    throw new DomainError(
      'NO_GATEWAY_AVAILABLE',
      `No enabled ${criteria.mode} gateway connection supports ${criteria.currency}`,
    );
  }

  if (criteria.needsConnectedAccount) {
    pool = pool.filter((connection) => connection.supportsConnectedAccounts);
    if (pool.length === 0) {
      throw new DomainError(
        'CONNECTED_ACCOUNTS_NOT_SUPPORTED',
        'This payment has a payee providerAccountRef, but no matching gateway connection supports connected accounts',
      );
    }
  }

  const ordered = [...pool].sort(
    (a, b) =>
      a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const [primary, ...rest] = ordered;
  return primary ? [primary, ...rest.filter((c) => c.isFallback)] : [];
}
