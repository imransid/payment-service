import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSha256Hex(key: string, value: string | Buffer): string {
  return createHmac('sha256', key).update(value).digest('hex');
}

/**
 * Compares two strings in constant time, so an attacker cannot learn how many characters
 * matched from how long the check took. Both sides are hashed first, which makes the lengths equal.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest(),
  );
}

/** Random URL-safe token (base64url) with the given number of random bytes. */
export function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

const LOWER_ALPHANUMERIC = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Random string of lower case letters and digits, without modulo bias. */
export function randomLowerAlphanumeric(length: number): string {
  let result = '';
  for (let i = 0; i < length; i++) {
    result += LOWER_ALPHANUMERIC[randomInt(LOWER_ALPHANUMERIC.length)];
  }
  return result;
}
