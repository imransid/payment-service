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
