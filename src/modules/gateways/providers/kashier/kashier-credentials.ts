import { DomainError } from '../../../../shared/domain/domain-error.js';
import type { DecryptedCredentials } from '../../application/payment-provider.port.js';

// Kashier credentials, from https://developers.kashier.io/docs/get-started/api-keys and the
// OpenAPI spec: the Secret Key goes raw in the "Authorization" header, the Payment API Key in the
// "api-key" header (and signs webhooks), merchantId looks like "MID-123-123". Keys differ per mode.

export const KASHIER_CREDENTIAL_FIELDS = [
  'secretKey',
  'apiKey',
  'merchantId',
] as const;

export interface KashierCredentials {
  secretKey: string;
  apiKey: string;
  merchantId: string;
}

const MERCHANT_ID = /^MID-\d+-\d+$/;

export function validateKashierCredentials(
  input: unknown,
): DecryptedCredentials {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid(
      'credentials must be an object with secretKey, apiKey and merchantId',
    );
  }
  const value = input as Record<string, unknown>;
  const unknownFields = Object.keys(value).filter(
    (key) => !(KASHIER_CREDENTIAL_FIELDS as readonly string[]).includes(key),
  );
  if (unknownFields.length > 0) {
    throw invalid(`unknown credential fields: ${unknownFields.join(', ')}`);
  }
  for (const field of KASHIER_CREDENTIAL_FIELDS) {
    const fieldValue = value[field];
    if (
      typeof fieldValue !== 'string' ||
      fieldValue.trim() === '' ||
      fieldValue.length > 500
    ) {
      throw invalid(`${field} is required (a non-empty string)`);
    }
  }
  if (!MERCHANT_ID.test((value['merchantId'] as string).trim())) {
    throw invalid('merchantId must look like MID-123-456');
  }
  return {
    secretKey: (value['secretKey'] as string).trim(),
    apiKey: (value['apiKey'] as string).trim(),
    merchantId: (value['merchantId'] as string).trim(),
  };
}

/** Reads typed Kashier credentials from the decrypted map. */
export function kashierCredentials(
  credentials: DecryptedCredentials,
): KashierCredentials {
  return {
    secretKey: credentials['secretKey'] ?? '',
    apiKey: credentials['apiKey'] ?? '',
    merchantId: credentials['merchantId'] ?? '',
  };
}

// Messages never echo the values, only the field names.
function invalid(message: string): DomainError {
  return new DomainError('INVALID_CREDENTIALS', `Kashier ${message}`);
}
