import type { LogFn } from 'pino';
import type { Options } from 'pino-http';
import type { LogConfig } from '../../../config/app-config.js';
import { maskCardNumbers, maskCardNumbersInText } from './card-number-mask.js';

const SENSITIVE_HEADERS = [
  'authorization',
  'api-key',
  'x-api-key',
  'x-admin-key',
  'cookie',
];

const SENSITIVE_KEYS = [
  'password',
  'secret',
  'secretKey',
  'apiKey',
  'credentials',
  'signingSecret',
  'token',
  'cardNumber',
  'cvv',
  // Gateway credential names beyond Kashier's (Telr: authkey, Remote API key, advice secret).
  'authkey',
  'authKey',
  'remoteKey',
  'adviceSecret',
  'key',
];

/** Paths pino replaces with [REDACTED] before a log line is written. */
export const REDACTED_PATHS = [
  ...SENSITIVE_HEADERS.map((header) => `req.headers["${header}"]`),
  'res.headers["set-cookie"]',
  // Each key at the top level, one level down and two levels down.
  ...SENSITIVE_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
];

/**
 * Options for pino-http (request logging) and the pino logger behind it.
 * The correlation id middleware sets req.id first; pino-http reuses it,
 * and customAttributeKeys renames it to "correlationId" in every log line.
 */
export function buildPinoHttpOptions({ level, format }: LogConfig): Options {
  return {
    level,
    customAttributeKeys: { reqId: 'correlationId' },
    // Log lines written during a request carry the correlation id, not the whole request object.
    quietReqLogger: true,
    customLogLevel: (_req, res, error) => {
      if (error || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    // Docker and load balancers call /health every few seconds. Logging each call is noise.
    autoLogging: { ignore: (req) => req.url === '/health' },
    // Response headers are the same on every request, so only the status code is logged.
    serializers: {
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    formatters: {
      log: (object) => maskCardNumbers(object) as Record<string, unknown>,
    },
    hooks: {
      logMethod(args, method) {
        const masked = args.map((arg) =>
          typeof arg === 'string' ? maskCardNumbersInText(arg) : arg,
        ) as Parameters<LogFn>;
        method.apply(this, masked);
      },
    },
    transport:
      format === 'pretty'
        ? {
            target: 'pino-pretty',
            options: {
              singleLine: true,
              translateTime: 'SYS:HH:MM:ss.l',
              ignore: 'pid,hostname',
            },
          }
        : undefined,
  };
}
