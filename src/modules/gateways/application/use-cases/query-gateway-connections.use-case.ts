import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { ClientAppRepository } from '../../../client-apps/application/client-app.repository.js';
import { loadClientApp } from '../../../client-apps/application/client-app-lookup.js';
import {
  type GatewayConnectionRecord,
  GatewayConnectionRepository,
} from '../gateway-connection.repository.js';

/** Read side for the admin API: list a client app's connections, or get one. */
@Injectable()
export class QueryGatewayConnectionsUseCase {
  constructor(
    private readonly connections: GatewayConnectionRepository,
    private readonly clientApps: ClientAppRepository,
  ) {}

  async list(clientAppId: string): Promise<GatewayConnectionRecord[]> {
    await loadClientApp(this.clientApps, clientAppId);
    return this.connections.listForClientApp(clientAppId);
  }

  async get(clientAppId: string, id: string): Promise<GatewayConnectionRecord> {
    return loadConnection(this.connections, clientAppId, id);
  }
}

export async function loadConnection(
  connections: GatewayConnectionRepository,
  clientAppId: string,
  id: string,
): Promise<GatewayConnectionRecord> {
  const connection = await connections.findForClientApp(clientAppId, id);
  if (!connection) {
    throw new DomainError(
      'GATEWAY_CONNECTION_NOT_FOUND',
      'Gateway connection not found for this client app',
    );
  }
  return connection;
}
