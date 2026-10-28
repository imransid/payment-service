import { randomBytes } from 'node:crypto';
import { EncryptionService } from './encryption.service.js';
import { EnvKeyProvider } from './key-provider.js';

const KEY = randomBytes(32).toString('base64');

function service(key = KEY, id = 'k1') {
  return new EncryptionService(new EnvKeyProvider(key, id));
}

describe('EncryptionService (AES-256-GCM)', () => {
  const secret = JSON.stringify({
    secretKey: 'sk_test_123',
    merchantId: 'MID-1-1',
  });

  it('round-trips a secret', () => {
    const encryption = service();
    const encrypted = encryption.encrypt(secret, 'gateway-connection:a');

    expect(encryption.decrypt(encrypted, 'gateway-connection:a')).toBe(secret);
  });

  it('stores ciphertext, iv, auth tag and key id, and never the plaintext', () => {
    const encrypted = service().encrypt(secret, 'aad');

    expect(encrypted.keyId).toBe('k1');
    expect(Buffer.from(encrypted.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(encrypted.authTag, 'base64')).toHaveLength(16);
    expect(JSON.stringify(encrypted)).not.toContain('sk_test_123');
  });

  it('uses a fresh IV every time, so equal secrets never look equal', () => {
    const encryption = service();
    const first = encryption.encrypt(secret, 'aad');
    const second = encryption.encrypt(secret, 'aad');

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it('refuses tampered ciphertext', () => {
    const encryption = service();
    const encrypted = encryption.encrypt(secret, 'aad');
    const bytes = Buffer.from(encrypted.ciphertext, 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;

    expect(() =>
      encryption.decrypt(
        { ...encrypted, ciphertext: bytes.toString('base64') },
        'aad',
      ),
    ).toThrow();
  });

  it('refuses a ciphertext moved to another record (aad mismatch)', () => {
    const encryption = service();
    const encrypted = encryption.encrypt(secret, 'gateway-connection:a');

    expect(() =>
      encryption.decrypt(encrypted, 'gateway-connection:b'),
    ).toThrow();
  });

  it('refuses the wrong key and unknown key ids', () => {
    const encrypted = service().encrypt(secret, 'aad');
    const otherKey = service(randomBytes(32).toString('base64'));

    expect(() => otherKey.decrypt(encrypted, 'aad')).toThrow();
    expect(() =>
      service().decrypt({ ...encrypted, keyId: 'k9' }, 'aad'),
    ).toThrow(/Unknown encryption key id/);
  });

  it('refuses a master key that is not 32 bytes', () => {
    expect(() => service(randomBytes(16).toString('base64'))).toThrow(
      /32 bytes/,
    );
  });
});
