import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EncryptedValue } from '../../application/encrypted-value.js';
import { SecretCipher } from '../../application/secret-cipher.js';
import { KeyProvider } from './key-provider.js';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // the recommended IV size for GCM

/**
 * AES-256-GCM encryption for secrets at rest (gateway credentials, webhook signing secrets).
 *
 * - A fresh random IV for every encryption, so the same secret never encrypts to the same bytes.
 * - GCM's auth tag detects any change to the ciphertext: tampered data fails to decrypt.
 * - "aad" (additional authenticated data) binds the ciphertext to its owner, for example
 *   "gateway-connection:<id>". Copying one row's encrypted credentials onto another row
 *   makes decryption fail, instead of silently using the wrong gateway account.
 */
@Injectable()
export class EncryptionService extends SecretCipher {
  constructor(private readonly keys: KeyProvider) {
    super();
  }

  encrypt(plaintext: string, aad: string): EncryptedValue {
    const { id, key } = this.keys.activeKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      keyId: id,
    };
  }

  /** Throws if the key is unknown, the data was changed, or the aad does not match. */
  decrypt(value: EncryptedValue, aad: string): string {
    const key = this.keys.keyById(value.keyId);
    if (!key) {
      throw new Error(`Unknown encryption key id "${value.keyId}"`);
    }
    const decipher = createDecipheriv(
      ALGORITHM,
      key,
      Buffer.from(value.iv, 'base64'),
    );
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(value.authTag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }
}
