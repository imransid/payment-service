import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Caller, RateLimiter } from '../../application/rate-limiter.js';
import { ADMIN_KEY_HEADER } from '../auth/admin-key.guard.js';
import { ApiException, ErrorCode } from '../errors/api-error.js';

const API_KEY_HEADER = 'x-api-key';

/**
 * Global guard (registered in AppModule, so it runs before the auth guards): counts every
 * request and answers 429 TOO_MANY_REQUESTS with retry-after when a caller goes over its limit.
 * Every answer carries x-ratelimit-limit and x-ratelimit-remaining.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly limiter: RateLimiter) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.limiter.enabled) return true;
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const decision = this.limiter.check(callerOf(req));
    res.setHeader('x-ratelimit-limit', String(decision.limit));
    res.setHeader('x-ratelimit-remaining', String(decision.remaining));
    if (!decision.allowed) {
      res.setHeader('retry-after', String(decision.retryAfterSeconds));
      throw new ApiException(
        429,
        ErrorCode.TooManyRequests,
        `Too many requests. Try again in ${decision.retryAfterSeconds} seconds.`,
      );
    }
    return true;
  }
}

function callerOf(req: Request): Caller {
  const apiKey = header(req, API_KEY_HEADER);
  if (apiKey) return { kind: 'api-key', key: apiKey };
  const adminKey = header(req, ADMIN_KEY_HEADER);
  if (adminKey) return { kind: 'admin-key', key: adminKey };
  // req.ip honours TRUST_PROXY_HOPS (configureApp), so behind a load balancer it is the client's IP.
  return { kind: 'ip', ip: req.ip ?? 'unknown' };
}

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}
