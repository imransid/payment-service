import { DomainError } from '../../../../shared/domain/domain-error.js';
import type { DecryptedCredentials } from '../../application/payment-provider.port.js';

// Telr credentials (docs.telr.com, reference/payment-page, webhook, request-methods):
// - storeId: the "store" number sent with every call;
// - authKey: the Hosted Payment Page "authkey" (create and check);
// - adviceSecret: the secret Telr hashes into "tran_check" on every Transaction Advice;
// - remoteKey (optional): the Remote API key, only needed for refunds.

export const TELR_CREDENTIAL_FIELDS = [
  'storeId',
  'authKey',
  'adviceSecret',
  'remoteKey (optional, for refunds)',
] as const;

const FIELDS = ['storeId', 'authKey', 'adviceSecret', 'remoteKey'];
const REQUIRED = ['storeId', 'authKey', 'adviceSecret'];

export interface TelrCredentials {
  storeId: string;
  authKey: string;
  adviceSecret: string;
  remoteKey: string;
}

export function validateTelrCredentials(input: unknown): DecryptedCredentials {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid(
      'credentials must be an object with storeId, authKey and adviceSecret',
    );
  }
  const value = input as Record<string, unknown>;
  const unknownFields = Object.keys(value).filter(
    (key) => !FIELDS.includes(key),
  );
  if (unknownFields.length > 0) {
    throw invalid(`unknown credential fields: ${unknownFields.join(', ')}`);
  }
  const clean: Record<string, string> = {};
  for (const field of FIELDS) {
    const fieldValue = value[field];
    if (fieldValue === undefined && !REQUIRED.includes(field)) continue;
    if (
      typeof fieldValue !== 'string' ||
      fieldValue.trim() === '' ||
      fieldValue.length > 500
    ) {
      throw invalid(`${field} is required (a non-empty string)`);
    }
    clean[field] = fieldValue.trim();
  }
  if (!/^\d{1,15}$/.test(clean['storeId'] ?? '')) {
    throw invalid('storeId must be the store number (digits only)');
  }
  return clean;
}

/** Reads typed Telr credentials from the decrypted map. */
export function telrCredentials(
  credentials: DecryptedCredentials,
): TelrCredentials {
  return {
    storeId: credentials['storeId'] ?? '',
    authKey: credentials['authKey'] ?? '',
    adviceSecret: credentials['adviceSecret'] ?? '',
    remoteKey: credentials['remoteKey'] ?? '',
  };
}

// Messages never echo the values, only the field names.
function invalid(message: string): DomainError {
  return new DomainError('INVALID_CREDENTIALS', `Telr ${message}`);
}
