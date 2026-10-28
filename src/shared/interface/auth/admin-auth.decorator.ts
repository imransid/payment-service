import {
  applyDecorators,
  createParamDecorator,
  type ExecutionContext,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiSecurity } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuditContext } from '../../application/audit-context.js';
import { SecurityScheme } from '../swagger/api-tags.js';
import { ADMIN_ACTOR_HEADER, AdminKeyGuard } from './admin-key.guard.js';

/**
 * Marks a controller or route as admin-only: the guard, the Swagger lock icon (admin-key scheme)
 * and the optional x-admin-actor header, in one decorator so they can never drift apart.
 */
export function AdminAuth(): ClassDecorator & MethodDecorator {
  return applyDecorators(
    UseGuards(AdminKeyGuard),
    ApiSecurity(SecurityScheme.AdminKey),
    ApiHeader({
      name: ADMIN_ACTOR_HEADER,
      required: false,
      description:
        'Optional: who is doing this (for example your name). Recorded in the audit log.',
      example: 'rafa',
    }),
  );
}

/** Audit context of the current admin request: who, and which correlation id. */
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuditContext => {
    const req = context.switchToHttp().getRequest<Request>();
    return {
      actor: req.adminActor ?? 'admin',
      correlationId: typeof req.id === 'string' ? req.id : undefined,
    };
  },
);
