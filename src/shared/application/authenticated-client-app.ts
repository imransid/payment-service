/**
 * The client app behind the x-api-key of the current request. Every client-facing query is
 * scoped by this id, never by an id from the request body (tenant isolation).
 */
export interface AuthenticatedClientApp {
  id: string;
  name: string;
  /** Mode of the API key used: a test key only ever uses test gateway connections. */
  mode: 'test' | 'live';
  apiKeyId: string;
}
