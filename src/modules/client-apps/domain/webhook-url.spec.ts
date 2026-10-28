import { DomainError } from '../../../shared/domain/domain-error.js';
import { validateWebhookUrl } from './webhook-url.js';

describe('validateWebhookUrl', () => {
  it('accepts https anywhere', () => {
    expect(
      validateWebhookUrl('https://gostyle.example.com/hooks/payments', false),
    ).toBe('https://gostyle.example.com/hooks/payments');
  });

  it('accepts http for localhost only when running locally', () => {
    expect(validateWebhookUrl('http://localhost:3000/hooks', true)).toBe(
      'http://localhost:3000/hooks',
    );
    expect(() =>
      validateWebhookUrl('http://localhost:3000/hooks', false),
    ).toThrow(DomainError);
  });

  it.each([
    'http://gostyle.example.com/hooks',
    'ftp://gostyle.example.com/hooks',
    'https://user:pass@gostyle.example.com/hooks',
    'not a url',
  ])('rejects %s', (url) => {
    expect(() => validateWebhookUrl(url, true)).toThrow(DomainError);
  });
});
