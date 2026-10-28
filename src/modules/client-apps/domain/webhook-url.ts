import { DomainError } from '../../../shared/domain/domain-error.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A client app's webhook URL: absolute, https, no credentials in it.
 * Plain http is accepted only for localhost, and only when the service runs locally.
 */
export function validateWebhookUrl(
  input: string,
  allowLocalHttp: boolean,
): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid(`"${input}" is not a valid URL`);
  }
  if (url.username || url.password) {
    throw invalid('The webhook URL must not contain a user or password');
  }
  if (url.protocol === 'https:') return url.toString();
  if (
    url.protocol === 'http:' &&
    allowLocalHttp &&
    LOCAL_HOSTS.has(url.hostname)
  ) {
    return url.toString();
  }
  throw invalid(
    allowLocalHttp
      ? 'The webhook URL must use https (http is only allowed for localhost)'
      : 'The webhook URL must use https',
  );
}

function invalid(message: string): DomainError {
  return new DomainError('INVALID_WEBHOOK_URL', message);
}
