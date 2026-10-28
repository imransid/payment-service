import { RateLimitStore } from '../../application/rate-limit-store.js';

interface Window {
  count: number;
  resetAt: number;
}

/**
 * Counts in this process's memory. Fine for one instance; with several instances each counts
 * on its own, so the real limit is the setting times the number of instances (use a shared
 * store such as Redis then). Ended windows are swept at most once per window, so memory stays
 * bounded by the callers of the last minute.
 */
export class InMemoryRateLimitStore extends RateLimitStore {
  private readonly windows = new Map<string, Window>();
  private lastSweep = 0;

  hit(
    bucket: string,
    windowMs: number,
    now: Date,
  ): { count: number; resetAt: Date } {
    const nowMs = now.getTime();
    this.sweep(nowMs, windowMs);
    let window = this.windows.get(bucket);
    if (!window || window.resetAt <= nowMs) {
      window = { count: 0, resetAt: nowMs + windowMs };
      this.windows.set(bucket, window);
    }
    window.count += 1;
    return { count: window.count, resetAt: new Date(window.resetAt) };
  }

  /** How many buckets are held right now (for tests). */
  get size(): number {
    return this.windows.size;
  }

  private sweep(nowMs: number, windowMs: number): void {
    if (nowMs - this.lastSweep < windowMs) return;
    this.lastSweep = nowMs;
    for (const [bucket, window] of this.windows) {
      if (window.resetAt <= nowMs) this.windows.delete(bucket);
    }
  }
}
