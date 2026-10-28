import {
  constantTimeEquals,
  hmacSha256Hex,
  randomLowerAlphanumeric,
  randomToken,
  sha256Hex,
} from './hashing.js';

describe('hashing helpers', () => {
  it('computes SHA-256 as hex', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('computes HMAC-SHA256 as hex (RFC 4231 test case 2)', () => {
    expect(hmacSha256Hex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('compares strings of any length without throwing', () => {
    expect(constantTimeEquals('same', 'same')).toBe(true);
    expect(constantTimeEquals('same', 'other')).toBe(false);
    expect(constantTimeEquals('', 'something much longer')).toBe(false);
  });

  it('creates random tokens of the expected shape', () => {
    expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomLowerAlphanumeric(12)).toMatch(/^[a-z0-9]{12}$/);
    expect(randomToken(32)).not.toBe(randomToken(32));
  });
});
