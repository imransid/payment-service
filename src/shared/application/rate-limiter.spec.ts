import type { Clock } from '../domain/clock.js';
import { InMemoryRateLimitStore } from '../infrastructure/rate-limit/in-memory-rate-limit.store.js';
import { RateLimiter } from './rate-limiter.js';

const START = new Date('2026-10-28T12:00:00.000Z');

class FakeClock implements Clock {
  constructor(private current: Date) {}
  now(): Date {
    return new Date(this.current);
  }
  advanceSeconds(seconds: number): void {
    this.current = new Date(this.current.getTime() + seconds * 1000);
  }
}

function setup(perKeyPerMinute = 3, perIpPerMinute = 2) {
  const clock = new FakeClock(START);
  const store = new InMemoryRateLimitStore();
  const limiter = new RateLimiter(
    { enabled: true, perKeyPerMinute, perIpPerMinute },
    store,
    clock,
  );
  return { limiter, store, clock };
}

const apiKey = (key: string) => ({ kind: 'api-key' as const, key });

describe('RateLimiter', () => {
  it('allows up to the limit in a minute, then refuses with the seconds to wait', () => {
    const { limiter, clock } = setup(3);

    const decisions = [1, 2, 3].map(() => limiter.check(apiKey('psk_a')));
    clock.advanceSeconds(20);
    const fourth = limiter.check(apiKey('psk_a'));

    expect(decisions.map((d) => [d.allowed, d.remaining])).toEqual([
      [true, 2],
      [true, 1],
      [true, 0],
    ]);
    expect(fourth).toEqual({
      allowed: false,
      limit: 3,
      remaining: 0,
      retryAfterSeconds: 40,
    });
  });

  it('starts counting again in the next window', () => {
    const { limiter, clock } = setup(1);
    limiter.check(apiKey('psk_a'));
    expect(limiter.check(apiKey('psk_a')).allowed).toBe(false);

    clock.advanceSeconds(60);

    expect(limiter.check(apiKey('psk_a')).allowed).toBe(true);
  });

  it('counts each key on its own, so one client app cannot slow down another', () => {
    const { limiter } = setup(1);
    limiter.check(apiKey('psk_a'));

    expect(limiter.check(apiKey('psk_a')).allowed).toBe(false);
    expect(limiter.check(apiKey('psk_b')).allowed).toBe(true);
    expect(limiter.check({ kind: 'admin-key', key: 'psk_a' }).allowed).toBe(
      true,
    );
  });

  it('uses the IP limit for callers without a key', () => {
    const { limiter } = setup(10, 2);
    const ip = { kind: 'ip' as const, ip: '203.0.113.7' };

    expect([1, 2, 3].map(() => limiter.check(ip).allowed)).toEqual([
      true,
      true,
      false,
    ]);
    expect(limiter.check({ kind: 'ip', ip: '203.0.113.8' }).allowed).toBe(true);
  });

  it('never keeps the key itself, only its hash', () => {
    const { limiter, store } = setup();
    const hit = vi.spyOn(store, 'hit');

    limiter.check(apiKey('psk_test_secret_value'));

    const bucket = hit.mock.calls[0]?.[0] ?? '';
    expect(bucket).toMatch(/^api-key:[0-9a-f]{64}$/);
    expect(bucket).not.toContain('psk_test_secret_value');
  });
});

describe('InMemoryRateLimitStore', () => {
  it('forgets ended windows, so memory stays small', () => {
    const store = new InMemoryRateLimitStore();
    for (let i = 0; i < 100; i++) store.hit(`ip:${i}`, 60_000, START);
    expect(store.size).toBe(100);

    store.hit('ip:new', 60_000, new Date(START.getTime() + 61_000));

    expect(store.size).toBe(1);
  });
});
