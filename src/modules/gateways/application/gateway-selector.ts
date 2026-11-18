import { Injectable } from '@nestjs/common';
import { selectGatewayConnections } from '../domain/gateway-selection.js';
import {
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from './gateway-connection.repository.js';
import { ProviderRegistry } from './provider-registry.js';
import { ProviderSettingsRepository } from './provider-settings.repository.js';

export interface GatewaySelectionRequest {
  clientAppId: string;
  mode: 'test' | 'live';
  currency: string;
  requestedProvider?: string;
  needsConnectedAccount: boolean;
}

/**
 * Loads a client app's connections and applies the selection rules from the domain.
 * Returns them in the order to try: primary first, then fallbacks.
 * Switching an app to another gateway is therefore only a data change (priority, enabled flag).
 * A provider switched off with the kill switch is treated like one with no adapter: the next
 * connection takes over, and a request naming it fails fast.
 */
@Injectable()
export class GatewaySelector {
  constructor(
    private readonly connections: GatewayConnectionRepository,
    private readonly registry: ProviderRegistry,
    private readonly settings: ProviderSettingsRepository,
  ) {}

  async select(
    request: GatewaySelectionRequest,
  ): Promise<GatewayConnectionRecord[]> {
    const connections = await this.connections.listForClientApp(
      request.clientAppId,
    );
    return selectGatewayConnections(connections, {
      ...request,
      knownProviders: await this.availableProviders(),
    });
  }

  /** Providers with an adapter here that are not switched off (kill switch). */
  async availableProviders(): Promise<Set<string>> {
    const disabled = await this.settings.disabledProviders();
    return new Set(
      [...this.registry.names()].filter((name) => !disabled.has(name)),
    );
  }
}
