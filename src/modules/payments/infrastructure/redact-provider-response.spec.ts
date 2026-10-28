import { redactProviderResponse } from './redact-provider-response.js';

describe('redactProviderResponse', () => {
  it('removes secrets a gateway echoes back and masks card numbers', () => {
    const result = redactProviderResponse({
      _id: 'sess_1',
      apiKey: 'echoed-payment-api-key',
      paymentParams: { amount: '100.00', hash: 'abc', order: 'att_1' },
      card: { number: '5123450000000008' },
      history: [{ status: 'CREATED', signature: 'x' }],
    });

    expect(result).toEqual({
      _id: 'sess_1',
      apiKey: '[REDACTED]',
      paymentParams: { amount: '100.00', hash: '[REDACTED]', order: 'att_1' },
      card: { number: '[CARD ****0008]' },
      history: [{ status: 'CREATED', signature: '[REDACTED]' }],
    });
  });
});
