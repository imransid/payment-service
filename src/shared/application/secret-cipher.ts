import type { EncryptedValue } from './encrypted-value.js';

/**
 * Port for encrypting one secret at rest, bound to its owner (the "aad", for example
 * "client-webhook-endpoint:<clientAppId>"). Implemented by EncryptionService (AES-256-GCM).
 */
export abstract class SecretCipher {
  abstract encrypt(plaintext: string, aad: string): EncryptedValue;
  abstract decrypt(value: EncryptedValue, aad: string): string;
}
