import { DomainError } from '../../../shared/domain/domain-error.js';

export type ApiKeyMode = 'test' | 'live';
export type ApiKeyStatus = 'active' | 'expiring' | 'expired' | 'revoked';

/** At most this many usable keys per mode, so rotation (old and new key side by side) works and keys do not pile up. */
export const MAX_ACTIVE_KEYS_PER_MODE = 2;

export interface ApiKeyState {
  mode: ApiKeyMode;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/**
 * active: works, no end date. expiring: works until expiresAt (being rotated out).
 * expired: rotation grace period is over. revoked: switched off by an admin.
 */
export function apiKeyStatus(key: ApiKeyState, now: Date): ApiKeyStatus {
  if (key.revokedAt) return 'revoked';
  if (key.expiresAt && key.expiresAt.getTime() <= now.getTime())
    return 'expired';
  if (key.expiresAt) return 'expiring';
  return 'active';
}

export function isApiKeyUsable(key: ApiKeyState, now: Date): boolean {
  const status = apiKeyStatus(key, now);
  return status === 'active' || status === 'expiring';
}

/** Throws when adding one more key of this mode would exceed the limit. */
export function assertCanAddKey(
  existing: ApiKeyState[],
  mode: ApiKeyMode,
  now: Date,
): void {
  const usable = existing.filter(
    (key) => key.mode === mode && isApiKeyUsable(key, now),
  ).length;
  if (usable >= MAX_ACTIVE_KEYS_PER_MODE) {
    throw new DomainError(
      'TOO_MANY_ACTIVE_API_KEYS',
      `This client app already has ${MAX_ACTIVE_KEYS_PER_MODE} usable ${mode} keys. Revoke one first.`,
    );
  }
}

/** Only a key that works and is not already being rotated out can be rotated. */
export function assertCanRotate(key: ApiKeyState, now: Date): void {
  const status = apiKeyStatus(key, now);
  if (status === 'expiring') {
    throw new DomainError(
      'API_KEY_ALREADY_ROTATING',
      'This key is already being rotated out',
    );
  }
  if (status !== 'active') {
    throw new DomainError('API_KEY_NOT_ACTIVE', `This key is ${status}`);
  }
}
