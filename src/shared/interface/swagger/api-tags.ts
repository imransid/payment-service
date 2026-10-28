/** Swagger tags. Controllers use these constants, never a raw string, so a typo cannot create a new tag. */
export const ApiTag = {
  Payments: 'Payments',
  Refunds: 'Refunds',
  Checkout: 'Checkout',
  ClientApp: 'Client App',
  ProviderWebhooks: 'Provider Webhooks',
  AdminClientApps: 'Admin: Client Apps',
  AdminGatewayConnections: 'Admin: Gateway Connections',
  AdminPayments: 'Admin: Payments',
  AdminWebhookDeliveries: 'Admin: Webhook Deliveries',
  AdminAuditLog: 'Admin: Audit Log',
  TestingFakeGateway: 'Testing: Fake Gateway',
  TestingWebhookReceiver: 'Testing: Webhook Receiver',
  Health: 'Health',
} as const;
export type ApiTag = (typeof ApiTag)[keyof typeof ApiTag];

/** Descriptions, in the order the tags appear in /docs. Tags without endpoints are hidden. */
export const API_TAG_DESCRIPTIONS: Record<ApiTag, string> = {
  [ApiTag.Payments]:
    'Create payments and send customers to checkout. Auth: x-api-key.',
  [ApiTag.Refunds]: 'Full and partial refunds. Auth: x-api-key.',
  [ApiTag.Checkout]:
    'Where the gateway sends the customer back after paying. Called by browsers, no auth.',
  [ApiTag.ClientApp]:
    'Who am I: the client app behind the API key, and its settings. Auth: x-api-key.',
  [ApiTag.ProviderWebhooks]:
    'Webhooks from payment gateways. Checked by signature, no API key.',
  [ApiTag.AdminClientApps]:
    'Register client apps, issue and rotate API keys, allowed return origins, webhook URLs. Auth: x-admin-key.',
  [ApiTag.AdminGatewayConnections]:
    'Gateway credentials and routing for each client app. Auth: x-admin-key.',
  [ApiTag.AdminPayments]:
    'Find payments across client apps and resolve payments that need review. Auth: x-admin-key.',
  [ApiTag.AdminWebhookDeliveries]:
    'Webhooks sent to client apps, and resending them. Auth: x-admin-key.',
  [ApiTag.AdminAuditLog]:
    'Every admin action, with before and after (secrets masked). Auth: x-admin-key.',
  [ApiTag.TestingFakeGateway]:
    'A pretend gateway for local testing without real money. Only exists when FAKE_PROVIDER_ENABLED=true, never in production.',
  [ApiTag.TestingWebhookReceiver]:
    'A pretend client app webhook URL that checks signatures and remembers what it got. Only exists when FAKE_PROVIDER_ENABLED=true, never in production.',
  [ApiTag.Health]:
    'Liveness and readiness checks for Docker and load balancers. No auth.',
};

/** Names of the security schemes, as used in @ApiSecurity(...). */
export const SecurityScheme = {
  ApiKey: 'api-key',
  AdminKey: 'admin-key',
} as const;
