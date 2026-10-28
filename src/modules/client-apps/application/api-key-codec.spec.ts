import { generateApiKey, hashApiKey, parseApiKey } from './api-key-codec.js';

describe('api key codec', () => {
  it('generates keys that parse back to their prefix and mode', () => {
    const generated = generateApiKey('live');

    expect(generated.key).toMatch(/^psk_live_[a-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
    expect(generated.key.startsWith(`${generated.prefix}_`)).toBe(true);
    expect(parseApiKey(generated.key)).toEqual({
      prefix: generated.prefix,
      mode: 'live',
    });
  });

  it('stores only a hash, and the hash matches the key', () => {
    const generated = generateApiKey('test');

    expect(generated.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.hash).toBe(hashApiKey(generated.key));
    expect(generated.hash).not.toContain(generated.key);
  });

  it('never repeats a key', () => {
    const keys = new Set(
      Array.from({ length: 50 }, () => generateApiKey('test').key),
    );
    expect(keys.size).toBe(50);
  });

  it.each([
    '',
    'psk_test_abc',
    'psk_prod_abcdefghijkl_' + 'a'.repeat(43),
    'psk_test_ABCDEFGHIJKL_' + 'a'.repeat(43),
    'psk_test_abcdefghijkl_' + 'a'.repeat(42),
    'psk_test_abcdefghijkl_' + 'a'.repeat(43) + ' ',
    'Bearer psk_test_abcdefghijkl_' + 'a'.repeat(43),
  ])('rejects malformed key %j', (key) => {
    expect(parseApiKey(key)).toBeNull();
  });
});
