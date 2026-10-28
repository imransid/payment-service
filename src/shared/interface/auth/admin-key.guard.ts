import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { AppConfig } from '../../../config/app-config.js';
import { constantTimeEquals } from '../../infrastructure/crypto/hashing.js';
import { ApiException, ErrorCode } from '../errors/api-error.js';
import './request-context.js';

export const ADMIN_KEY_HEADER = 'x-admin-key';
export const ADMIN_ACTOR_HEADER = 'x-admin-actor';

// Optional free-text name of the person behind the admin key, recorded in the audit log.
const SAFE_ACTOR = /^[A-Za-z0-9 ._@-]{1,100}$/;

/**
 * Protects admin endpoints with the single admin key from env (ADMIN_KEY).
 * Compared in constant time. The same 401 for "missing" and "wrong", so callers learn nothing.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  constructor(private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const given = req.headers[ADMIN_KEY_HEADER];

    if (
      typeof given !== 'string' ||
      !constantTimeEquals(given, this.config.adminKey)
    ) {
      throw new ApiException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.Unauthorized,
        'Missing or invalid admin key',
      );
    }

    const actor = req.headers[ADMIN_ACTOR_HEADER];
    req.adminActor =
      typeof actor === 'string' && SAFE_ACTOR.test(actor)
        ? `admin:${actor}`
        : 'admin';
    return true;
  }
}
