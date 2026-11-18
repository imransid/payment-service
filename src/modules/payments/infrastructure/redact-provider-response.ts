import { maskCardNumbers } from '../../../shared/infrastructure/logger/card-number-mask.js';

// Gateway responses can echo secrets back (Kashier's create-session response includes "apiKey").
// Before a response is stored, these fields are removed and card-like numbers are masked.
// "authkey" and "remotekey" cover other gateways' names (Telr); a field named exactly "key"
// too (Telr Remote API), without catching names that merely end in "key".
const SECRET_FIELD =
  /(secret|password|token|apikey|api_key|authkey|remotekey|authorization|hash|signature|cvv|cardnumber)|^key$/i;
const MAX_DEPTH = 8;

export function redactProviderResponse(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || depth >= MAX_DEPTH) {
    return maskCardNumbers(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactProviderResponse(item, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_FIELD.test(key)
        ? '[REDACTED]'
        : redactProviderResponse(item, depth + 1),
    ]),
  );
}
