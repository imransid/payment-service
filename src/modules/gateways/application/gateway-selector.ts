import { Injectable } from '@nestjs/common';
import { selectGatewayConnections } from '../domain/gateway-selection.js';
import {
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from './gateway-connection.repository.js';
import { ProviderRegistry } from './provider-registry.js';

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
 */
@Injectable()
export class GatewaySelector {
  constructor(
    private readonly connections: GatewayConnectionRepository,
    private readonly registry: ProviderRegistry,
  ) {}

  async select(
    request: GatewaySelectionRequest,
  ): Promise<GatewayConnectionRecord[]> {
    const connections = await this.connections.listForClientApp(
      request.clientAppId,
    );
    return selectGatewayConnections(connections, {
      ...request,
      knownProviders: this.registry.names(),
    });
  }
}
