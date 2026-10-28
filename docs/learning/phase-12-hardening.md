# Phase 12: Hardening

What this phase added:
- **Rate limiting:** per API key, per admin key, and per IP for requests without a key.
- **The proxy setting:** `TRUST_PROXY_HOPS`, so the real client IP is used behind a load balancer.
- **429 documented everywhere,** with the docs guard checking it.
- **Docs:**
  - `docs/SECURITY_REVIEW.md`: spec section 8, point by point, with files and tests, plus what to do before going live;
  - the README section "Integrate a new client app in 5 steps";
  - `docs/ADD_A_GATEWAY.md`.
- **Checked, already in place:** Swagger is off in production by default (`SWAGGER_ENABLED` defaults to false when `APP_ENV=production`; tested in `env.validation.spec.ts` since Phase 1).

## How rate limiting works

1. A **global guard** (`RateLimitGuard`, registered as `APP_GUARD`) runs on every request, before the API key and admin key guards.
2. It works out **who is calling**:
   - an `x-api-key` header: that key;
   - an `x-admin-key` header: the admin key;
   - neither: the client IP.
3. It counts the call in a **one-minute window** for that caller. The limits (`RATE_LIMIT_PER_KEY_PER_MINUTE` and `RATE_LIMIT_PER_IP_PER_MINUTE`) both default to 300.
4. **Under the limit:** the answer carries `x-ratelimit-limit` and `x-ratelimit-remaining`.
5. **Over the limit:** 429 `TOO_MANY_REQUESTS` in the standard error shape, plus `retry-after` (seconds until the window resets).

**Why per key and not per IP for client apps:** several client apps may run behind the same IP (one cloud NAT), and one busy app must not slow down the others. Each key gets its own budget.

**Why keys are hashed:** the limiter needs a bucket name, not the key. It uses SHA-256 of the key, so the raw key never sits in memory longer than the request.

**Limit:** the counts live in memory, per instance. With 3 instances, the effective limit is 3 x 300. The store is behind a port (`RateLimitStore`), so a Redis version can replace it without touching the guard.

## Files

### `src/shared/application/rate-limit-store.ts`
- **What:** the port, `hit(bucket, windowMs, now)`, which returns `{ count, resetAt }`.
- **Reusable:** yes.

### `src/shared/application/rate-limiter.ts`
- **What:** `RateLimiter.check(caller)` returns allowed, limit, remaining and retry-after. It holds the settings token `RATE_LIMIT_SETTINGS`, which tests override with small limits.
- **Why this way:** pure logic with an injected clock and store, so the unit tests move time by hand.
- **Without it:** one misbehaving client (or a loop bug) could flood the service and, through it, Kashier.

### `src/shared/infrastructure/rate-limit/in-memory-rate-limit.store.ts`
- **What:** a fixed-window counter in a `Map`. It sweeps ended windows at most once per window, so memory holds only the callers of the last minute.

### `src/shared/interface/rate-limit/rate-limit.guard.ts`
- **What:** the global guard. It reads the caller from the headers or the IP, sets the headers, and throws `ApiException(429, ...)`. The exception filter turns that into the standard error body with the correlation id.

### `src/app.module.ts`, `src/shared/infrastructure/core.module.ts`
- **What:** `APP_GUARD: RateLimitGuard`, plus the providers for the settings, the store and the limiter.

### `src/configure-app.ts`
- **What:** `app.set('trust proxy', TRUST_PROXY_HOPS)` when it is more than 0.
- **Without it:** behind a load balancer, every caller without a key looks like the balancer and shares one bucket.

### `src/main.ts` (correction)
- **What changed:** removed the `app.enableShutdownHooks()` added in Phase 9.
- **Why:** `configureApp` already calls it (since Phase 1). The comment now sits on that call, and `docs/learning/phase-09-notifications.md` and the SPEC decision log were corrected.

### `src/shared/interface/swagger/api-standard-errors.decorator.ts`
- **What:** 429 is now always documented, next to 500. The one controller that listed 429 by hand (`createPayment`) no longer does.

### Config
- `RATE_LIMIT_ENABLED`, `RATE_LIMIT_PER_KEY_PER_MINUTE`, `RATE_LIMIT_PER_IP_PER_MINUTE` and `TRUST_PROXY_HOPS`, in `env.validation.ts`, `app-config.ts`, `.env.example` and `vitest.config.e2e.ts`.
- The e2e config uses 1,000,000 per minute, because tests send many requests from one IP.
- `.env.example` also corrects an old comment: the e2e setup no longer resets the test database.

### Docs
- `docs/SECURITY_REVIEW.md`, `docs/ADD_A_GATEWAY.md`, and the README sections "Run it locally" (adds the key setup and `npm run db:migrate`) and "Integrate a new client app in 5 steps".

## Tests

**Unit (`rate-limiter.spec.ts`):**
- the limit and the retry-after;
- a new window;
- keys counted separately (and the admin key);
- the IP limit;
- only a hash is stored;
- the store forgets ended windows.

**E2E (`test/rate-limit.e2e-spec.ts`)**, with small limits injected:
- 429 in the standard shape with `retry-after`, and the headers counting down;
- one app's key doesn't affect another's;
- per-IP limits behind one proxy (`X-Forwarded-For`, with a subclass of `AppConfig` that returns 1 hop);
- the admin key has its own bucket.

**Docs guard (`test/docs.e2e-spec.ts`):** a new test checks that every endpoint documents 429.

**Postman:** "Responses carry rate limit headers" in "05 Security checks".
