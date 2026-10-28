const FIRST_DELAY_SECONDS = 30;
const MAX_DELAY_SECONDS = 3600;

/**
 * Wait before the next automatic try, after `attempts` failed tries:
 * 30 s, 1 min, 2 min, 4 min ... doubling, never more than 1 hour.
 */
export function retryDelaySeconds(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(FIRST_DELAY_SECONDS * 2 ** exponent, MAX_DELAY_SECONDS);
}
