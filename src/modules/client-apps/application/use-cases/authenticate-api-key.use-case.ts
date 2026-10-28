import { Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedClientApp } from '../../../../shared/application/authenticated-client-app.js';
import { CLOCK, type Clock } from '../../../../shared/domain/clock.js';
import { constantTimeEquals } from '../../../../shared/infrastructure/crypto/hashing.js';
import { isApiKeyUsable } from '../../domain/api-key-rules.js';
import { hashApiKey, parseApiKey } from '../api-key-codec.js';
import { ClientAppRepository } from '../client-app.repository.js';

// lastUsedAt is written at most once a minute per key, so busy apps do not cause a write per request.
const TOUCH_INTERVAL_MS = 60_000;

/**
 * Turns an x-api-key value into the client app it belongs to, or null.
 * Steps: check the format, find the key by its public prefix, compare hashes in constant time,
 * check it is not revoked or expired, check the app is active.
 */
@Injectable()
export class AuthenticateApiKeyUseCase {
  constructor(
    private readonly repository: ClientAppRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    rawKey: string | undefined,
  ): Promise<AuthenticatedClientApp | null> {
    if (!rawKey) return null;
    const parsed = parseApiKey(rawKey);
    if (!parsed) return null;

    const stored = await this.repository.findApiKeyByPrefix(parsed.prefix);
    if (!stored) return null;
    if (!constantTimeEquals(hashApiKey(rawKey), stored.keyHash)) return null;

    const now = this.clock.now();
    if (!isApiKeyUsable(stored, now) || !stored.clientApp.isActive) return null;

    if (
      !stored.lastUsedAt ||
      now.getTime() - stored.lastUsedAt.getTime() > TOUCH_INTERVAL_MS
    ) {
      // Best effort: a failed timestamp update must never fail the request.
      void this.repository
        .updateApiKey(stored.id, { lastUsedAt: now })
        .catch(() => undefined);
    }

    return {
      id: stored.clientApp.id,
      name: stored.clientApp.name,
      mode: stored.mode,
      apiKeyId: stored.id,
    };
  }
}
