import { AppEnv, parseSwaggerServers, validateEnv } from './env.validation.js';

// The smallest valid env. Each test changes only what it is about.
const BASE: Record<string, unknown> = {
  APP_ENV: 'local',
  DATABASE_URL: 'postgresql://payments:payments@localhost:5434/payments',
  ADMIN_KEY: 'test-admin-key-0123456789abcdefghijklmnop',
  ENCRYPTION_KEY: 'p9TziuwfVS8pV/a23MjmYbPvHmEskDtOHx/aKz47/DE=',
};

function env(overrides: Record<string, unknown> = {}) {
  return validateEnv({ ...BASE, ...overrides });
}

function errorMessageOf(overrides: Record<string, unknown>): string {
  try {
    env(overrides);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('Expected validateEnv to throw');
}

describe('validateEnv', () => {
  it('accepts a minimal local env and fills in the defaults', () => {
    expect(env()).toMatchObject({
      APP_ENV: AppEnv.Local,
      PORT: 8086,
      LOG_LEVEL: 'info',
      LOG_FORMAT: 'pretty',
      BODY_LIMIT: '100kb',
      SWAGGER_ENABLED: true,
    });
  });

  it('fails when APP_ENV is missing, instead of guessing local', () => {
    expect(errorMessageOf({ APP_ENV: undefined })).toContain('APP_ENV');
  });

  it('requires a postgres DATABASE_URL', () => {
    expect(errorMessageOf({ DATABASE_URL: undefined })).toContain(
      'DATABASE_URL',
    );
    expect(errorMessageOf({ DATABASE_URL: 'mysql://x' })).toContain(
      'DATABASE_URL',
    );
  });

  it('treats empty values as not set', () => {
    const result = env({ PORT: '', LOG_LEVEL: '' });

    expect(result.PORT).toBe(8086);
    expect(result.LOG_LEVEL).toBe('info');
  });

  it('parses numbers and rejects invalid ones', () => {
    expect(env({ PORT: '9000' }).PORT).toBe(9000);
    expect(errorMessageOf({ PORT: 'abc' })).toContain('PORT');
  });

  it('parses "false" as false (Boolean("false") would be true)', () => {
    expect(env({ SWAGGER_ENABLED: 'false' }).SWAGGER_ENABLED).toBe(false);
  });

  it('rejects booleans that are not "true" or "false"', () => {
    expect(errorMessageOf({ SWAGGER_ENABLED: 'yes' })).toContain(
      'SWAGGER_ENABLED',
    );
  });

  it('uses safe defaults in production: no Swagger, JSON logs', () => {
    const result = env({
      APP_ENV: 'production',
      PUBLIC_BASE_URL: 'https://payments.example.com',
    });

    expect(result.SWAGGER_ENABLED).toBe(false);
    expect(result.LOG_FORMAT).toBe('json');
  });

  it('requires basic auth for Swagger outside local', () => {
    expect(errorMessageOf({ APP_ENV: 'staging' })).toMatch(
      /SWAGGER_USER and SWAGGER_PASSWORD are required/,
    );
    expect(
      errorMessageOf({ APP_ENV: 'production', SWAGGER_ENABLED: 'true' }),
    ).toMatch(/SWAGGER_USER and SWAGGER_PASSWORD are required/);
  });

  it('accepts staging with Swagger credentials', () => {
    const result = env({
      APP_ENV: 'staging',
      SWAGGER_USER: 'docs',
      SWAGGER_PASSWORD: 'a-long-password',
    });

    expect(result.SWAGGER_ENABLED).toBe(true);
  });

  it('requires SWAGGER_USER and SWAGGER_PASSWORD together', () => {
    expect(errorMessageOf({ SWAGGER_USER: 'docs' })).toMatch(
      /must be set together/,
    );
  });

  it('never puts a secret value in the error message', () => {
    const tooShortPassword = 'pw-SECRET-1';

    const message = errorMessageOf({
      SWAGGER_USER: 'docs',
      SWAGGER_PASSWORD: tooShortPassword,
    });

    expect(message).toContain('SWAGGER_PASSWORD');
    expect(message).not.toContain(tooShortPassword);
  });

  it('requires a 32 byte base64 ENCRYPTION_KEY', () => {
    expect(errorMessageOf({ ENCRYPTION_KEY: undefined })).toContain(
      'ENCRYPTION_KEY',
    );
    expect(errorMessageOf({ ENCRYPTION_KEY: 'c2hvcnQ=' })).toContain(
      'ENCRYPTION_KEY',
    );
  });

  it('enables the fake provider in local only, and refuses it in production', () => {
    expect(env().FAKE_PROVIDER_ENABLED).toBe(true);
    expect(
      env({
        APP_ENV: 'production',
        PUBLIC_BASE_URL: 'https://payments.example.com',
      }).FAKE_PROVIDER_ENABLED,
    ).toBe(false);
    expect(
      errorMessageOf({ APP_ENV: 'production', FAKE_PROVIDER_ENABLED: 'true' }),
    ).toContain('FAKE_PROVIDER_ENABLED must not be true in production');
  });

  it('defaults PUBLIC_BASE_URL to localhost and requires https in production', () => {
    expect(env().PUBLIC_BASE_URL).toBe('http://localhost:8086');
    expect(
      env({ PUBLIC_BASE_URL: 'https://pay.example.com/' }).PUBLIC_BASE_URL,
    ).toBe('https://pay.example.com');
    expect(
      errorMessageOf({
        APP_ENV: 'production',
        PUBLIC_BASE_URL: 'http://pay.example.com',
      }),
    ).toContain('PUBLIC_BASE_URL must use https in production');
  });

  it('reports every problem at once', () => {
    const message = errorMessageOf({
      APP_ENV: undefined,
      PORT: '0',
      LOG_LEVEL: 'loud',
    });

    expect(message).toContain('APP_ENV');
    expect(message).toContain('PORT');
    expect(message).toContain('LOG_LEVEL');
  });
});

describe('parseSwaggerServers', () => {
  it('defaults to localhost on the configured port', () => {
    expect(parseSwaggerServers(undefined, 8086)).toEqual([
      { url: 'http://localhost:8086', description: 'Local' },
    ]);
  });

  it('parses comma separated url|description pairs', () => {
    expect(
      parseSwaggerServers(
        'http://localhost:8086|Local, https://payments.staging.example.com|Staging',
        8086,
      ),
    ).toEqual([
      { url: 'http://localhost:8086', description: 'Local' },
      { url: 'https://payments.staging.example.com', description: 'Staging' },
    ]);
  });

  it('rejects an entry without a valid URL or description', () => {
    expect(() => parseSwaggerServers('not-a-url|Local', 8086)).toThrow(
      /SWAGGER_SERVERS/,
    );
    expect(() => parseSwaggerServers('http://localhost:8086', 8086)).toThrow(
      /SWAGGER_SERVERS/,
    );
  });
});
