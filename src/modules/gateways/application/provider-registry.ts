import { DomainError } from '../../../shared/domain/domain-error.js';
import type { PaymentProviderPort } from './payment-provider.port.js';

/**
 * Maps a provider name ("kashier") to its adapter. Built once at startup from the adapters
 * listed in gateways.module.ts. Adding a gateway = one more adapter in that list.
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, PaymentProviderPort>();

  constructor(providers: readonly PaymentProviderPort[]) {
    for (const provider of providers) {
      if (this.providers.has(provider.name)) {
        throw new Error(`Two payment providers are named "${provider.name}"`);
      }
      this.providers.set(provider.name, provider);
    }
  }

  get(name: string): PaymentProviderPort {
    const provider = this.providers.get(name);
    if (!provider) {
      throw new DomainError(
        'UNKNOWN_PROVIDER',
        `"${name}" is not an available payment provider. Available: ${[...this.providers.keys()].join(', ')}`,
      );
    }
    return provider;
  }

  has(name: string): boolean {
    return this.providers.has(name);
  }

  names(): ReadonlySet<string> {
    return new Set(this.providers.keys());
  }

  list(): PaymentProviderPort[] {
    return [...this.providers.values()];
  }
}
