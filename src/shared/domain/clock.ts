/**
 * The current time, behind an interface. Code that depends on time (expiry, retries, retention)
 * asks a Clock instead of calling new Date(), so tests can use a fake clock and jump forward.
 */
export interface Clock {
  now(): Date;
}

/** Injection token for the Clock (interfaces do not exist at runtime). */
export const CLOCK = Symbol('Clock');
