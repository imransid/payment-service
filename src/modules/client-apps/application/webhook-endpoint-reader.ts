import { Injectable } from '@nestjs/common';
import { SecretCipher } from '../../../shared/application/secret-cipher.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  ClientAppRepository,
  type WebhookEndpointRecord,
} from './client-app.repository.js';

/** The signing secret is bound to its client app: a ciphertext copied to another app cannot be read. */
export function webhookSecretAad(clientAppId: string): string {
  return `client-webhook-endpoint:${clientAppId}`;
}

export interface DeliveryEndpoint {
  url: string;
  isEnabled: boolean;
  signingSecret: string;
}

/** Read side of client webhook endpoints. Exported for the notifications module. */
@Injectable()
export class WebhookEndpointReader {
  constructor(
    private readonly repository: ClientAppRepository,
    private readonly cipher: SecretCipher,
  ) {}

  /** For the admin API: settings only, never the secret. */
  async get(clientAppId: string): Promise<WebhookEndpointRecord> {
    const endpoint = await this.repository.findWebhookEndpoint(clientAppId);
    if (!endpoint) {
      throw new DomainError(
        'WEBHOOK_ENDPOINT_NOT_FOUND',
        'This client app has no webhook endpoint',
      );
    }
    return endpoint;
  }

  /** For sending: the URL and the decrypted signing secret, or null when none is set. */
  async getForDelivery(clientAppId: string): Promise<DeliveryEndpoint | null> {
    const endpoint = await this.repository.findWebhookEndpoint(clientAppId);
    if (!endpoint) return null;
    return {
      url: endpoint.url,
      isEnabled: endpoint.isEnabled,
      signingSecret: this.cipher.decrypt(
        endpoint.secret,
        webhookSecretAad(clientAppId),
      ),
    };
  }
}
