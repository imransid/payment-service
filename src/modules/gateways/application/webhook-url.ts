import type { WebhookProfile } from './payment-provider.port.js';

/**
 * The URL a gateway posts webhooks to, for one connection. The only place that builds it:
 * the checkout (sent per payment) and the admin connection response both use it.
 * - 'per-connection-url': /v1/webhooks/{provider}/{connectionId}; the URL picks the credentials.
 * - 'per-account-url': /v1/webhooks/{provider}; one URL per merchant account, set in the
 *   gateway's dashboard, and the order reference in the body leads to the connection.
 */
export function providerWebhookUrl(
  publicBaseUrl: string,
  connection: { provider: string; id: string },
  routing: WebhookProfile['routing'],
): string {
  const base = `${publicBaseUrl}/v1/webhooks/${connection.provider}`;
  return routing === 'per-account-url' ? base : `${base}/${connection.id}`;
}
