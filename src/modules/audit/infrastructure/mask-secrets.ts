// Field names whose values must never reach the audit log.
const SECRET_FIELD =
  /(secret|password|token|apikey|api_key|keyhash|credential|ciphertext|authtag|^iv$|^key$)/i;

const MAX_DEPTH = 8;

/**
 * Returns a deep copy where every value under a secret-looking field name is "[MASKED]".
 * Dates become ISO strings so the copy is plain JSON.
 */
export function maskSecrets(value: unknown, depth = 0): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object' || depth >= MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskSecrets(item, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_FIELD.test(key) ? '[MASKED]' : maskSecrets(item, depth + 1),
    ]),
  );
}
