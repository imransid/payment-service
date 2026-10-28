import type { Clock } from '../../src/shared/domain/clock.js';

/**
 * Real time plus an offset the test controls, so jobs can be run "an hour later" without waiting.
 * Replaces the CLOCK provider: payments, the fake gateway and the jobs all see the same time.
 */
export class TestClock implements Clock {
  private offsetMs = 0;

  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  advanceMinutes(minutes: number): void {
    this.offsetMs += minutes * 60_000;
  }

  reset(): void {
    this.offsetMs = 0;
  }
}
