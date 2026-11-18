import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { ClientAppRepository } from '../../../client-apps/application/client-app.repository.js';
import { loadClientApp } from '../../../client-apps/application/client-app-lookup.js';
import type { GatewayConnectionRecord } from '../gateway-connection.repository.js';
import { GatewaySelector } from '../gateway-selector.js';

export interface RoutingPreview {
  /** The connections a new payment would try, in order: primary first, then fallbacks. */
  connections: GatewayConnectionRecord[];
  /** Why no connection fits, when none does. */
  error: { code: string; message: string } | null;
}

/**
 * Shows which gateway a new payment would use right now, with the same selector payments use
 * (priority, enabled, currency, kill switch). Changes nothing. Use it before and after a switch.
 */
@Injectable()
export class PreviewRoutingUseCase {
  constructor(
    private readonly clientApps: ClientAppRepository,
    private readonly selector: GatewaySelector,
  ) {}

  async execute(
    clientAppId: string,
    mode: 'test' | 'live',
    currency: string,
  ): Promise<RoutingPreview> {
    await loadClientApp(this.clientApps, clientAppId);
    try {
      const connections = await this.selector.select({
        clientAppId,
        mode,
        currency,
        needsConnectedAccount: false,
      });
      return { connections, error: null };
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return {
        connections: [],
        error: { code: error.code, message: error.message },
      };
    }
  }
}
