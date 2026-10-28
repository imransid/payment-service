import type { EncryptedValue } from '../../../shared/application/encrypted-value.js';
import type { DecryptedCredentials } from './payment-provider.port.js';

/**
 * Encrypts gateway credentials for storage and decrypts them right before an adapter call.
 * Each ciphertext is bound to its connection id, so it cannot be reused for another connection.
 */
export abstract class CredentialsCipher {
  abstract encrypt(
    connectionId: string,
    credentials: DecryptedCredentials,
  ): EncryptedValue;
  abstract decrypt(
    connectionId: string,
    encrypted: EncryptedValue,
  ): DecryptedCredentials;
}
