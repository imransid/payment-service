import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AppEnv,
  type EnvironmentVariables,
  type LogFormat,
  type LogLevel,
  parseSwaggerServers,
  type SwaggerServer,
} from './env.validation.js';

export interface LogConfig {
  level: LogLevel;
  format: LogFormat;
}

export interface SwaggerConfig {
  enabled: boolean;
  credentials?: { user: string; password: string };
  servers: SwaggerServer[];
}

/**
 * Typed, read-only view of the validated env. Inject this, never ConfigService or process.env,
 * so every setting has one name, one type and one place where its default lives.
 */
@Injectable()
export class AppConfig {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  get env(): AppEnv {
    return this.config.get('APP_ENV', { infer: true });
  }

  get isLocal(): boolean {
    return this.env === AppEnv.Local;
  }

  get port(): number {
    return this.config.get('PORT', { infer: true });
  }

  get adminKey(): string {
    return this.config.get('ADMIN_KEY', { infer: true });
  }

  get encryption(): { key: string; keyId: string } {
    return {
      key: this.config.get('ENCRYPTION_KEY', { infer: true }),
      keyId: this.config.get('ENCRYPTION_KEY_ID', { infer: true }),
    };
  }

  /** Without a trailing slash, for example http://localhost:8086. */
  get publicBaseUrl(): string {
    return this.config.get('PUBLIC_BASE_URL', { infer: true });
  }

  get checkoutTtlMinutes(): number {
    return this.config.get('CHECKOUT_TTL_MINUTES', { infer: true });
  }

  get jobsEnabled(): boolean {
    return this.config.get('JOBS_ENABLED', { infer: true });
  }

  get outbox(): {
    intervalSeconds: number;
    batchSize: number;
    maxAttempts: number;
    webhookTimeoutMs: number;
  } {
    return {
      intervalSeconds: this.config.get('OUTBOX_INTERVAL_SECONDS', {
        infer: true,
      }),
      batchSize: this.config.get('OUTBOX_BATCH_SIZE', { infer: true }),
      maxAttempts: this.config.get('OUTBOX_MAX_ATTEMPTS', { infer: true }),
      webhookTimeoutMs: this.config.get('WEBHOOK_TIMEOUT_MS', { infer: true }),
    };
  }

  get reconciliation(): {
    intervalSeconds: number;
    afterMinutes: number;
    recheckMinutes: number;
    batchSize: number;
  } {
    return {
      intervalSeconds: this.config.get('RECONCILE_INTERVAL_SECONDS', {
        infer: true,
      }),
      afterMinutes: this.config.get('RECONCILE_AFTER_MINUTES', { infer: true }),
      recheckMinutes: this.config.get('RECONCILE_RECHECK_MINUTES', {
        infer: true,
      }),
      batchSize: this.config.get('RECONCILE_BATCH_SIZE', { infer: true }),
    };
  }

  get cleanup(): {
    intervalMinutes: number;
    idempotencyRetentionHours: number;
    webhookEventRetentionDays: number;
    outboxRetentionDays: number;
  } {
    return {
      intervalMinutes: this.config.get('CLEANUP_INTERVAL_MINUTES', {
        infer: true,
      }),
      idempotencyRetentionHours: this.config.get(
        'IDEMPOTENCY_RETENTION_HOURS',
        { infer: true },
      ),
      webhookEventRetentionDays: this.config.get(
        'WEBHOOK_EVENT_RETENTION_DAYS',
        { infer: true },
      ),
      outboxRetentionDays: this.config.get('OUTBOX_RETENTION_DAYS', {
        infer: true,
      }),
    };
  }

  get rateLimit(): {
    enabled: boolean;
    perKeyPerMinute: number;
    perIpPerMinute: number;
  } {
    return {
      enabled: this.config.get('RATE_LIMIT_ENABLED', { infer: true }),
      perKeyPerMinute: this.config.get('RATE_LIMIT_PER_KEY_PER_MINUTE', {
        infer: true,
      }),
      perIpPerMinute: this.config.get('RATE_LIMIT_PER_IP_PER_MINUTE', {
        infer: true,
      }),
    };
  }

  get trustProxyHops(): number {
    return this.config.get('TRUST_PROXY_HOPS', { infer: true });
  }

  get fakeProviderEnabled(): boolean {
    return this.config.get('FAKE_PROVIDER_ENABLED', { infer: true });
  }

  get databaseUrl(): string {
    return this.config.get('DATABASE_URL', { infer: true });
  }

  get bodyLimit(): string {
    return this.config.get('BODY_LIMIT', { infer: true });
  }

  get log(): LogConfig {
    return {
      level: this.config.get('LOG_LEVEL', { infer: true }),
      format: this.config.get('LOG_FORMAT', { infer: true }),
    };
  }

  get swagger(): SwaggerConfig {
    const user = this.config.get('SWAGGER_USER', { infer: true });
    const password = this.config.get('SWAGGER_PASSWORD', { infer: true });
    return {
      enabled: this.config.get('SWAGGER_ENABLED', { infer: true }),
      credentials: user && password ? { user, password } : undefined,
      servers: parseSwaggerServers(
        this.config.get('SWAGGER_SERVERS', { infer: true }),
        this.port,
      ),
    };
  }
}
