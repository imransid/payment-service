import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../domain/clock.js';
import { RateLimitStore } from './rate-limit-store.js';

export interface RateLimitSettings {
  enabled: boolean;
  /** Requests per minute for each API key, and for the admin key. */
  perKeyPerMinute: number;
  /** Requests per minute for each IP address, for requests without a key. */
  perIpPerMinute: number;
}

/** Injection token, so tests can use small limits without changing the environment. */
export const RATE_LIMIT_SETTINGS = Symbol('RateLimitSettings');

/** Who is calling: a key (counted per key, whoever uses it) or, without a key, an IP address. */
export type Caller =
  { kind: 'api-key' | 'admin-key'; key: string } | { kind: 'ip'; ip: string };

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the window resets (for the retry-after header). */
  retryAfterSeconds: number;
}

const WINDOW_MS = 60_000;

/**
 * Fixed one-minute windows per caller. Keys are counted per key, so one client app cannot slow
 * down the others. Keys are only ever held as a SHA-256 hash, never as the key itself.
 * Requests with a made-up key each get their own bucket; guessing a real key is still hopeless
 * (256 random bits), and unknown keys are rejected by the auth guard right after.
 */
@Injectable()
export class RateLimiter {
  constructor(
    @Inject(RATE_LIMIT_SETTINGS) private readonly settings: RateLimitSettings,
    private readonly store: RateLimitStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  get enabled(): boolean {
    return this.settings.enabled;
  }

  check(caller: Caller): RateLimitDecision {
    const limit =
      caller.kind === 'ip'
        ? this.settings.perIpPerMinute
        : this.settings.perKeyPerMinute;
    const bucket =
      caller.kind === 'ip'
        ? `ip:${caller.ip}`
        : `${caller.kind}:${createHash('sha256').update(caller.key).digest('hex')}`;
    const now = this.clock.now();
    const { count, resetAt } = this.store.hit(bucket, WINDOW_MS, now);
    return {
      allowed: count <= limit,
      limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((resetAt.getTime() - now.getTime()) / 1000),
      ),
    };
  }
}
