import { AppEnv, parseSwaggerServers, validateEnv } from './env.validation.js';

function errorMessageOf(config: Record<string, unknown>): string {
  try {
    validateEnv(config);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('Expected validateEnv to throw');
}

describe('validateEnv', () => {
  it('accepts a minimal local env and fills in the defaults', () => {
    const env = validateEnv({ APP_ENV: 'local' });

    expect(env).toMatchObject({
      APP_ENV: AppEnv.Local,
      PORT: 8086,
      LOG_LEVEL: 'info',
      LOG_FORMAT: 'pretty',
      BODY_LIMIT: '100kb',
      SWAGGER_ENABLED: true,
    });
  });

  it('fails when APP_ENV is missing, instead of guessing local', () => {
    expect(() => validateEnv({})).toThrow(/APP_ENV/);
  });

  it('treats empty values as not set', () => {
    const env = validateEnv({ APP_ENV: 'local', PORT: '', LOG_LEVEL: '' });

    expect(env.PORT).toBe(8086);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('parses numbers and rejects invalid ones', () => {
    expect(validateEnv({ APP_ENV: 'local', PORT: '9000' }).PORT).toBe(9000);
    expect(() => validateEnv({ APP_ENV: 'local', PORT: 'abc' })).toThrow(
      /PORT/,
    );
  });

  it('parses "false" as false (Boolean("false") would be true)', () => {
    const env = validateEnv({ APP_ENV: 'local', SWAGGER_ENABLED: 'false' });

    expect(env.SWAGGER_ENABLED).toBe(false);
  });

  it('rejects booleans that are not "true" or "false"', () => {
    expect(() =>
      validateEnv({ APP_ENV: 'local', SWAGGER_ENABLED: 'yes' }),
    ).toThrow(/SWAGGER_ENABLED/);
  });

  it('uses safe defaults in production: no Swagger, JSON logs', () => {
    const env = validateEnv({ APP_ENV: 'production' });

    expect(env.SWAGGER_ENABLED).toBe(false);
    expect(env.LOG_FORMAT).toBe('json');
  });

  it('requires basic auth for Swagger outside local', () => {
    expect(() => validateEnv({ APP_ENV: 'staging' })).toThrow(
      /SWAGGER_USER and SWAGGER_PASSWORD are required/,
    );
    expect(() =>
      validateEnv({
        APP_ENV: 'production',
        SWAGGER_ENABLED: 'true',
      }),
    ).toThrow(/SWAGGER_USER and SWAGGER_PASSWORD are required/);
  });

  it('accepts staging with Swagger credentials', () => {
    const env = validateEnv({
      APP_ENV: 'staging',
      SWAGGER_USER: 'docs',
      SWAGGER_PASSWORD: 'a-long-password',
    });

    expect(env.SWAGGER_ENABLED).toBe(true);
  });

  it('requires SWAGGER_USER and SWAGGER_PASSWORD together', () => {
    expect(() =>
      validateEnv({ APP_ENV: 'local', SWAGGER_USER: 'docs' }),
    ).toThrow(/must be set together/);
  });

  it('never puts a secret value in the error message', () => {
    const tooShortPassword = 'pw-SECRET-1';

    const message = errorMessageOf({
      APP_ENV: 'local',
      SWAGGER_USER: 'docs',
      SWAGGER_PASSWORD: tooShortPassword,
    });

    expect(message).toContain('SWAGGER_PASSWORD');
    expect(message).not.toContain(tooShortPassword);
  });

  it('reports every problem at once', () => {
    const message = errorMessageOf({ PORT: '0', LOG_LEVEL: 'loud' });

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
