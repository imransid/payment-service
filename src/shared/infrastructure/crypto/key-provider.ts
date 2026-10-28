/** A 32-byte AES key and its id. The id is stored next to every ciphertext. */
export interface EncryptionKey {
  id: string;
  key: Buffer;
}

/**
 * Where encryption keys come from. Today: one master key from env (EnvKeyProvider).
 * Later: a cloud KMS. Because each ciphertext stores its key id, old keys can stay readable
 * while new data uses a new key (key rotation).
 */
export abstract class KeyProvider {
  /** The key used for new encryptions. */
  abstract activeKey(): EncryptionKey;
  /** Any key that may have encrypted existing data, or undefined if unknown. */
  abstract keyById(id: string): Buffer | undefined;
}

/** Reads the master key from ENCRYPTION_KEY (32 bytes, base64) with id ENCRYPTION_KEY_ID. */
export class EnvKeyProvider extends KeyProvider {
  private readonly key: EncryptionKey;

  constructor(base64Key: string, id: string) {
    super();
    const key = Buffer.from(base64Key, 'base64');
    if (key.length !== 32) {
      throw new Error(
        'ENCRYPTION_KEY must be exactly 32 bytes, base64 encoded',
      );
    }
    this.key = { id, key };
  }

  activeKey(): EncryptionKey {
    return this.key;
  }

  keyById(id: string): Buffer | undefined {
    return id === this.key.id ? this.key.key : undefined;
  }
}
