import type { Clock } from '../../domain/clock.js';

/** The real clock. Tests replace it with a fake one. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
