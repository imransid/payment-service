import { DomainError } from '../../../shared/domain/domain-error.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Turns "https://Shop.Example.com:443/" into "https://shop.example.com".
 * Only a bare origin is accepted (no path, query, user or password), with https,
 * or plain http for localhost during development.
 */
export function normalizeReturnOrigin(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid(`"${input}" is not a valid URL`);
  }
  if (
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw invalid(
      'Give only the origin, like https://shop.example.com (no path, query or credentials)',
    );
  }
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) {
    return url.origin;
  }
  throw invalid(
    'The origin must use https (http is only allowed for localhost)',
  );
}

/**
 * True when returnUrl is an absolute http(s) URL whose origin is on the allowlist.
 * This is what stops open redirects: the checkout return page only redirects to listed sites.
 */
export function isReturnUrlAllowed(
  returnUrl: string,
  allowedOrigins: readonly string[],
): boolean {
  let url: URL;
  try {
    url = new URL(returnUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password) return false;
  return allowedOrigins.includes(url.origin);
}

function invalid(message: string): DomainError {
  return new DomainError('INVALID_RETURN_ORIGIN', message);
}
