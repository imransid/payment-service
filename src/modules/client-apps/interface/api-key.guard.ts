import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { ApiSecurity } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedClientApp } from '../../../shared/application/authenticated-client-app.js';
import '../../../shared/interface/auth/request-context.js';
import {
  ApiException,
  ErrorCode,
} from '../../../shared/interface/errors/api-error.js';
import { SecurityScheme } from '../../../shared/interface/swagger/api-tags.js';
import { AuthenticateApiKeyUseCase } from '../application/use-cases/authenticate-api-key.use-case.js';

export const API_KEY_HEADER = 'x-api-key';

/**
 * Protects client app endpoints. On success it puts the client app on the request;
 * every handler then scopes its queries by that id (tenant isolation).
 * Missing, malformed, unknown, revoked and expired keys all get the same 401, so callers learn nothing.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly authenticate: AuthenticateApiKeyUseCase) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers[API_KEY_HEADER];
    const clientApp = await this.authenticate.execute(
      typeof header === 'string' ? header : undefined,
    );
    if (!clientApp) {
      throw new ApiException(
        HttpStatus.UNAUTHORIZED,
        ErrorCode.Unauthorized,
        'Missing or invalid API key',
      );
    }
    req.clientApp = clientApp;
    return true;
  }
}

/** Marks a controller or route as client-app-only: the guard plus the Swagger api-key lock icon. */
export function ClientAppAuth(): ClassDecorator & MethodDecorator {
  return applyDecorators(
    UseGuards(ApiKeyGuard),
    ApiSecurity(SecurityScheme.ApiKey),
  );
}

/** The authenticated client app. Only use on routes protected by @ClientAppAuth(). */
export const CurrentClientApp = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedClientApp => {
    const clientApp = context.switchToHttp().getRequest<Request>().clientApp;
    if (!clientApp) {
      // A route forgot @ClientAppAuth(). Fail loudly instead of serving another tenant's data.
      throw new Error('CurrentClientApp used on a route without ClientAppAuth');
    }
    return clientApp;
  },
);
