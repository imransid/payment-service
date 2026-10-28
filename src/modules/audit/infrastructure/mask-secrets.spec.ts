import { maskSecrets } from './mask-secrets.js';

describe('maskSecrets', () => {
  it('masks secret-looking fields at any depth and keeps the rest', () => {
    const result = maskSecrets({
      name: 'Go Style',
      key: 'psk_test_abc_secret',
      keyHash: 'abc123',
      prefix: 'psk_test_abc',
      credentials: { secretKey: 'sk', merchantId: 'MID-1' },
      webhook: { url: 'https://example.com', signingSecret: 'whsec' },
      nested: [{ apiKey: 'x', label: 'ok' }],
    });

    expect(result).toEqual({
      name: 'Go Style',
      key: '[MASKED]',
      keyHash: '[MASKED]',
      prefix: 'psk_test_abc',
      credentials: '[MASKED]',
      webhook: { url: 'https://example.com', signingSecret: '[MASKED]' },
      nested: [{ apiKey: '[MASKED]', label: 'ok' }],
    });
  });

  it('turns dates and bigints into JSON-safe values', () => {
    expect(
      maskSecrets({ at: new Date('2026-10-28T10:00:00.000Z'), amount: 10000n }),
    ).toEqual({ at: '2026-10-28T10:00:00.000Z', amount: '10000' });
  });

  it('does not change the input', () => {
    const input = { password: 'p' };
    maskSecrets(input);
    expect(input.password).toBe('p');
  });
});
