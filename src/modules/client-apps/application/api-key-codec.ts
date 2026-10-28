import {
  randomLowerAlphanumeric,
  randomToken,
  sha256Hex,
} from '../../../shared/infrastructure/crypto/hashing.js';
import type { ApiKeyMode } from '../domain/api-key-rules.js';

/**
 * API key format: psk_<mode>_<12 char id>_<43 char secret>, for example
 * psk_test_k3j9x0m2p7qa_Vb8...  The part before the secret is the public "prefix":
 * stored in clear, shown in lists and used to find the key. Only a SHA-256 hash of the full key is stored.
 */
const KEY_PATTERN = /^(psk_(test|live)_[a-z0-9]{12})_[A-Za-z0-9_-]{43}$/;

export interface GeneratedApiKey {
  /** The full key. Shown to the admin once, never stored. */
  key: string;
  prefix: string;
  hash: string;
}

export function generateApiKey(mode: ApiKeyMode): GeneratedApiKey {
  const prefix = `psk_${mode}_${randomLowerAlphanumeric(12)}`;
  const key = `${prefix}_${randomToken(32)}`;
  return { key, prefix, hash: sha256Hex(key) };
}

/** Returns the prefix and mode of a well-formed key, or null for anything else. */
export function parseApiKey(
  key: string,
): { prefix: string; mode: ApiKeyMode } | null {
  const match = KEY_PATTERN.exec(key);
  if (!match) return null;
  return { prefix: match[1] as string, mode: match[2] as ApiKeyMode };
}

export function hashApiKey(key: string): string {
  return sha256Hex(key);
}
