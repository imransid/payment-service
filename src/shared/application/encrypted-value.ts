/** An encrypted secret as stored: AES-256-GCM parts, base64, plus the id of the key used. */
export interface EncryptedValue {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyId: string;
}
