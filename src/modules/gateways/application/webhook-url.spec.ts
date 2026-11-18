import { providerWebhookUrl } from './webhook-url.js';

describe('providerWebhookUrl', () => {
  const connection = {
    provider: 'kashier',
    id: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
  };

  it('puts the connection id in the URL when the gateway gets one URL per connection', () => {
    expect(
      providerWebhookUrl(
        'https://payments.example.com',
        connection,
        'per-connection-url',
      ),
    ).toBe(
      'https://payments.example.com/v1/webhooks/kashier/9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
    );
  });

  it('leaves the connection id out when the gateway has one URL per merchant account', () => {
    expect(
      providerWebhookUrl(
        'https://payments.example.com',
        { provider: 'telr', id: connection.id },
        'per-account-url',
      ),
    ).toBe('https://payments.example.com/v1/webhooks/telr');
  });
});
