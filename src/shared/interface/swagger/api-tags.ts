/** Swagger tags. Controllers use these constants, never a raw string, so a typo cannot create a new tag. */
export const ApiTag = {
  Payments: 'Payments',
  Refunds: 'Refunds',
  Checkout: 'Checkout',
  ProviderWebhooks: 'Provider Webhooks',
  AdminClientApps: 'Admin: Client Apps',
  AdminGatewayConnections: 'Admin: Gateway Connections',
  AdminWebhookDeliveries: 'Admin: Webhook Deliveries',
  Health: 'Health',
} as const;
export type ApiTag = (typeof ApiTag)[keyof typeof ApiTag];

/** Descriptions, in the order the tags appear in /docs. */
export const API_TAG_DESCRIPTIONS: Record<ApiTag, string> = {
  [ApiTag.Payments]:
    'Create payments and send customers to checkout. Auth: x-api-key.',
  [ApiTag.Refunds]: 'Full and partial refunds. Auth: x-api-key.',
  [ApiTag.Checkout]:
    'Where the gateway sends the customer back after paying. Called by browsers, no auth.',
  [ApiTag.ProviderWebhooks]:
    'Webhooks from payment gateways. Checked by signature, no API key.',
  [ApiTag.AdminClientApps]:
    'Register client apps, issue API keys, set webhook URLs. Auth: x-admin-key.',
  [ApiTag.AdminGatewayConnections]:
    'Gateway credentials and routing for each client app. Auth: x-admin-key.',
  [ApiTag.AdminWebhookDeliveries]:
    'Webhooks sent to client apps, and resending them. Auth: x-admin-key.',
  [ApiTag.Health]: 'Liveness check for Docker and load balancers. No auth.',
};

/** Names of the security schemes, as used in @ApiSecurity(...). */
export const SecurityScheme = {
  ApiKey: 'api-key',
  AdminKey: 'admin-key',
} as const;
