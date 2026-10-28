import {
  plainToInstance,
  Transform,
  type TransformFnParams,
} from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum AppEnv {
  Local = 'local',
  Staging = 'staging',
  Production = 'production',
}

export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_FORMATS = ['pretty', 'json'] as const;
export type LogFormat = (typeof LOG_FORMATS)[number];

export interface SwaggerServer {
  url: string;
  description: string;
}

// Env values always arrive as strings, and an empty value (FOO=) means "not set".
// These helpers read the raw value, so class-transformer never guesses types on its own.
function rawValue({ obj, key }: TransformFnParams): unknown {
  const value: unknown = obj[key];
  return value === '' ? undefined : value;
}

function toNumber(params: TransformFnParams): unknown {
  const value = rawValue(params);
  return value === undefined ? undefined : Number(value);
}

// Boolean('false') is true in JavaScript, so booleans need an explicit parse.
function toBoolean(params: TransformFnParams): unknown {
  const value = rawValue(params);
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return value; // left as is, so @IsBoolean reports it
}

/** Every env var the app reads. Validated once at boot by validateEnv. */
export class EnvironmentVariables {
  /** Required on purpose: a missing APP_ENV must never silently mean "local" in production. */
  @Transform(rawValue)
  @IsEnum(AppEnv)
  APP_ENV: AppEnv;

  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 8086;

  /** Postgres connection string, for example postgresql://user:pass@localhost:5434/payments. */
  @Transform(rawValue)
  @Matches(/^postgres(ql)?:\/\/.+/, {
    message: 'DATABASE_URL must be a postgresql:// connection string',
  })
  DATABASE_URL: string;

  /** Secret for the admin endpoints (header x-admin-key). At least 32 characters. */
  @Transform(rawValue)
  @IsString()
  @MinLength(32)
  ADMIN_KEY: string;

  /** Master key for secrets at rest (AES-256-GCM): 32 random bytes, base64. */
  @Transform(rawValue)
  @Matches(/^[A-Za-z0-9+/]{43}=$/, {
    message:
      'ENCRYPTION_KEY must be 32 bytes, base64 encoded (generate with: openssl rand -base64 32)',
  })
  ENCRYPTION_KEY: string;

  /** Id stored next to every ciphertext, so the key can be rotated later. */
  @Transform(rawValue)
  @Matches(/^[A-Za-z0-9._-]{1,40}$/, {
    message:
      'ENCRYPTION_KEY_ID must be 1 to 40 letters, digits, dots, dashes or underscores',
  })
  ENCRYPTION_KEY_ID: string = 'k1';

  /** Public URL of this service. Gateways send customers back and post webhooks to it. */
  @Transform(rawValue)
  @IsOptional()
  @IsString()
  PUBLIC_BASE_URL: string;

  /** How long a checkout session stays open at the gateway, in minutes (5 to 1440). */
  @Transform(toNumber)
  @IsInt()
  @Min(5)
  @Max(1440)
  CHECKOUT_TTL_MINUTES: number = 60;

  /** Run background jobs (outbox relay, reconciliation, cleanup) in this process. */
  @Transform(toBoolean)
  @IsBoolean()
  JOBS_ENABLED: boolean = true;

  /** How often the outbox relay looks for webhooks to send, in seconds. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(3600)
  OUTBOX_INTERVAL_SECONDS: number = 5;

  /** How many webhooks one relay run sends at most. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(500)
  OUTBOX_BATCH_SIZE: number = 20;

  /** Delivery tries before a webhook is marked FAILED (visible in the admin API). */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(50)
  OUTBOX_MAX_ATTEMPTS: number = 12;

  /** How long a client app's webhook URL may take to answer, in milliseconds. */
  @Transform(toNumber)
  @IsInt()
  @Min(1000)
  @Max(30000)
  WEBHOOK_TIMEOUT_MS: number = 10000;

  /** How often the reconciliation job re-checks pending payments with the gateway, in seconds. */
  @Transform(toNumber)
  @IsInt()
  @Min(10)
  @Max(3600)
  RECONCILE_INTERVAL_SECONDS: number = 120;

  /** Attempts younger than this are left alone (the customer may still be paying), in minutes. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(1440)
  RECONCILE_AFTER_MINUTES: number = 10;

  /** The same attempt is asked about again at most this often, in minutes. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(1440)
  RECONCILE_RECHECK_MINUTES: number = 10;

  /** How many attempts one reconciliation run checks at most. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(1000)
  RECONCILE_BATCH_SIZE: number = 50;

  /** How often the cleanup job runs, in minutes. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(1440)
  CLEANUP_INTERVAL_MINUTES: number = 60;

  /** Idempotency records are kept this long: a retry with the same key within it gets the first answer. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(720)
  IDEMPOTENCY_RETENTION_HOURS: number = 24;

  /** Raw gateway webhooks (provider_webhook_events) are kept this long, in days. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(3650)
  WEBHOOK_EVENT_RETENTION_DAYS: number = 90;

  /** DELIVERED and SKIPPED outbound webhooks (and their delivery records) are kept this long, in days. FAILED ones are kept. */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(3650)
  OUTBOX_RETENTION_DAYS: number = 30;

  /** Rate limiting: answers 429 when a caller sends too many requests. */
  @Transform(toBoolean)
  @IsBoolean()
  RATE_LIMIT_ENABLED: boolean = true;

  /** Requests per minute for each API key (and for the admin key). */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  RATE_LIMIT_PER_KEY_PER_MINUTE: number = 300;

  /** Requests per minute for each IP address, for requests without a key (webhooks, checkout return). */
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  RATE_LIMIT_PER_IP_PER_MINUTE: number = 300;

  /**
   * How many proxies (load balancers) sit in front of the service. 0 = none: the IP of the TCP
   * connection is the client. Set it to the real number, or every client looks like the proxy.
   */
  @Transform(toNumber)
  @IsInt()
  @Min(0)
  @Max(10)
  TRUST_PROXY_HOPS: number = 0;

  /** The pretend gateway for local testing. Optional: on in local, off elsewhere, never allowed in production. */
  @Transform(toBoolean)
  @IsOptional()
  @IsBoolean()
  FAKE_PROVIDER_ENABLED: boolean;

  @Transform(rawValue)
  @IsIn(LOG_LEVELS)
  LOG_LEVEL: LogLevel = 'info';

  /** Optional in .env. Always set after validateEnv: pretty in local, json elsewhere. */
  @Transform(rawValue)
  @IsOptional()
  @IsIn(LOG_FORMATS)
  LOG_FORMAT: LogFormat;

  @Transform(rawValue)
  @Matches(/^\d+(b|kb|mb)$/i, {
    message: 'BODY_LIMIT must look like 100kb or 1mb',
  })
  BODY_LIMIT: string = '100kb';

  /** Optional in .env. Always set after validateEnv: off in production, on elsewhere. */
  @Transform(toBoolean)
  @IsOptional()
  @IsBoolean()
  SWAGGER_ENABLED: boolean;

  @Transform(rawValue)
  @IsOptional()
  @IsString()
  SWAGGER_USER?: string;

  @Transform(rawValue)
  @IsOptional()
  @IsString()
  @MinLength(12)
  SWAGGER_PASSWORD?: string;

  /** Comma separated "url|description" pairs, for example "http://localhost:8086|Local". */
  @Transform(rawValue)
  @IsOptional()
  @IsString()
  SWAGGER_SERVERS?: string;
}

/**
 * Passed to ConfigModule.forRoot. Runs once at boot and throws if anything is wrong,
 * so the app never starts with a bad config.
 */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  // exposeUnsetFields: false keeps the class defaults when a value is empty.
  const env = plainToInstance(EnvironmentVariables, config, {
    exposeUnsetFields: false,
  });
  const errors = validateSync(env).flatMap((error) =>
    Object.values(error.constraints ?? {}),
  );

  // Defaults that depend on APP_ENV.
  env.LOG_FORMAT ??= env.APP_ENV === AppEnv.Local ? 'pretty' : 'json';
  env.SWAGGER_ENABLED ??= env.APP_ENV !== AppEnv.Production;
  env.FAKE_PROVIDER_ENABLED ??= env.APP_ENV === AppEnv.Local;
  env.PUBLIC_BASE_URL = (
    env.PUBLIC_BASE_URL ?? `http://localhost:${env.PORT}`
  ).replace(/\/+$/, '');

  errors.push(...crossFieldErrors(env));
  if (errors.length > 0) {
    // Messages name the variable and the rule, never the value, so secrets cannot leak into logs.
    throw new Error(
      `Invalid environment variables:\n${errors.map((e) => `  - ${e}`).join('\n')}`,
    );
  }
  return env;
}

function crossFieldErrors(env: EnvironmentVariables): string[] {
  const errors: string[] = [];
  const hasUser = env.SWAGGER_USER !== undefined;
  const hasPassword = env.SWAGGER_PASSWORD !== undefined;

  if (hasUser !== hasPassword) {
    errors.push('SWAGGER_USER and SWAGGER_PASSWORD must be set together');
  }
  if (env.SWAGGER_ENABLED && env.APP_ENV !== AppEnv.Local && !hasUser) {
    errors.push(
      `SWAGGER_USER and SWAGGER_PASSWORD are required when Swagger is enabled and APP_ENV is ${env.APP_ENV}`,
    );
  }
  try {
    parseSwaggerServers(env.SWAGGER_SERVERS, env.PORT);
  } catch (error) {
    errors.push((error as Error).message);
  }
  if (env.FAKE_PROVIDER_ENABLED && env.APP_ENV === AppEnv.Production) {
    errors.push('FAKE_PROVIDER_ENABLED must not be true in production');
  }
  if (!URL.canParse(env.PUBLIC_BASE_URL)) {
    errors.push(
      'PUBLIC_BASE_URL must be an absolute URL, for example https://payments.example.com',
    );
  } else if (
    env.APP_ENV === AppEnv.Production &&
    !env.PUBLIC_BASE_URL.startsWith('https://')
  ) {
    errors.push('PUBLIC_BASE_URL must use https in production');
  }
  return errors;
}

/** Parses SWAGGER_SERVERS. Without it, Swagger points at http://localhost:PORT. */
export function parseSwaggerServers(
  raw: string | undefined,
  port: number,
): SwaggerServer[] {
  if (!raw) return [{ url: `http://localhost:${port}`, description: 'Local' }];

  return raw.split(',').map((entry) => {
    const [url = '', description = ''] = entry
      .split('|')
      .map((part) => part.trim());
    if (!URL.canParse(url) || !description) {
      throw new Error(
        `SWAGGER_SERVERS entry "${entry.trim()}" must look like "https://host|Description"`,
      );
    }
    return { url, description };
  });
}
