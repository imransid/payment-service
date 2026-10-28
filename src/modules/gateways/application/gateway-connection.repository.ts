import type { EncryptedValue } from '../../../shared/application/encrypted-value.js';
import type { SelectableConnection } from '../domain/gateway-selection.js';

export interface GatewayConnectionRecord extends SelectableConnection {
  clientAppId: string;
  label: string | null;
  /** Encrypted. Decrypt only right before a gateway call (CredentialsCipher). */
  credentials: EncryptedValue;
  updatedAt: Date;
}

export interface GatewayConnectionChanges {
  label?: string | null;
  isEnabled?: boolean;
  priority?: number;
  isFallback?: boolean;
  supportedCurrencies?: string[];
  supportsConnectedAccounts?: boolean;
  credentials?: EncryptedValue;
}

export abstract class GatewayConnectionRepository {
  abstract create(
    data: Omit<GatewayConnectionRecord, 'createdAt' | 'updatedAt'>,
  ): Promise<GatewayConnectionRecord>;
  /** Any client app. Only for webhooks, where the URL carries the connection id. */
  abstract findById(id: string): Promise<GatewayConnectionRecord | null>;
  /** Scoped to one client app: a connection of another app is "not found". */
  abstract findForClientApp(
    clientAppId: string,
    id: string,
  ): Promise<GatewayConnectionRecord | null>;
  abstract listForClientApp(
    clientAppId: string,
  ): Promise<GatewayConnectionRecord[]>;
  abstract update(
    id: string,
    changes: GatewayConnectionChanges,
  ): Promise<GatewayConnectionRecord>;
  abstract delete(id: string): Promise<void>;
  abstract hasAttempts(id: string): Promise<boolean>;
}
