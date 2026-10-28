import { DomainError } from '../../../shared/domain/domain-error.js';
import { isReturnUrlAllowed, normalizeReturnOrigin } from './return-origin.js';

describe('normalizeReturnOrigin', () => {
  it.each([
    ['https://shop.example.com', 'https://shop.example.com'],
    ['https://Shop.Example.COM/', 'https://shop.example.com'],
    ['https://shop.example.com:443', 'https://shop.example.com'],
    ['https://shop.example.com:8443', 'https://shop.example.com:8443'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1:5173', 'http://127.0.0.1:5173'],
  ])('accepts %s as %s', (input, expected) => {
    expect(normalizeReturnOrigin(input)).toBe(expected);
  });

  it.each([
    'shop.example.com',
    'http://shop.example.com',
    'https://shop.example.com/return',
    'https://shop.example.com?x=1',
    'https://user:pass@shop.example.com',
    'javascript:alert(1)',
    'ftp://shop.example.com',
  ])('rejects %s', (input) => {
    expect(() => normalizeReturnOrigin(input)).toThrow(DomainError);
  });
});

describe('isReturnUrlAllowed', () => {
  const allowed = ['https://shop.example.com', 'http://localhost:3000'];

  it.each([
    'https://shop.example.com/orders/42/paid',
    'https://SHOP.example.com/orders?x=1',
    'http://localhost:3000/result',
  ])('allows %s', (url) => {
    expect(isReturnUrlAllowed(url, allowed)).toBe(true);
  });

  it.each([
    'https://evil.example.com/orders',
    'https://shop.example.com.evil.com/orders',
    'https://shop.example.com:8443/orders',
    'http://shop.example.com/orders',
    'https://user@shop.example.com/orders',
    '//shop.example.com/orders',
    '/orders',
    'javascript:alert(1)',
  ])('blocks %s', (url) => {
    expect(isReturnUrlAllowed(url, allowed)).toBe(false);
  });
});
