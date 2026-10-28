// 13 to 19 digits, optionally split by single spaces or dashes, which is how card numbers are written.
const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;
const MAX_DEPTH = 6;

/** Luhn checksum: every real card number passes it, most random digit runs do not. */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Replaces card-like numbers in a string with "[CARD ****1234]". */
export function maskCardNumbersInText(text: string): string {
  return text.replace(CARD_CANDIDATE, (match) => {
    const digits = match.replace(/[ -]/g, '');
    return passesLuhn(digits) ? `[CARD ****${digits.slice(-4)}]` : match;
  });
}

/**
 * Returns a copy of strings, arrays and plain objects with card-like numbers masked.
 * Class instances (requests, errors) are returned untouched: walking them would be slow,
 * and pino serializes them separately.
 */
export function maskCardNumbers(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return maskCardNumbersInText(value);
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskCardNumbers(item, depth + 1));
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      maskCardNumbers(item, depth + 1),
    ]),
  );
}
