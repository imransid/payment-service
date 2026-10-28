/**
 * Port: counts hits per bucket in fixed time windows. The in-memory version counts per app
 * instance; a shared store (Redis) can replace it when the service runs on several instances.
 */
export abstract class RateLimitStore {
  /** Counts one hit and returns the count in the current window and when that window ends. */
  abstract hit(
    bucket: string,
    windowMs: number,
    now: Date,
  ): { count: number; resetAt: Date };
}
