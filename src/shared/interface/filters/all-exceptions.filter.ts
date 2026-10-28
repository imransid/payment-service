import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../domain/domain-error.js';
import { type ApiErrorBody, ErrorCode } from '../errors/api-error.js';
import { httpStatusForDomainError } from '../errors/domain-error-status.js';

const CODE_BY_STATUS: Record<number, string> = {
  400: ErrorCode.BadRequest,
  401: ErrorCode.Unauthorized,
  403: ErrorCode.Forbidden,
  404: ErrorCode.NotFound,
  409: ErrorCode.Conflict,
  413: ErrorCode.PayloadTooLarge,
  422: ErrorCode.UnprocessableEntity,
  429: ErrorCode.TooManyRequests,
  502: ErrorCode.ProviderUnavailable,
  503: ErrorCode.ServiceUnavailable,
};

/**
 * Turns every error into { error: { code, message, details? }, correlationId }.
 * Unknown errors become a generic 500: the real message and stack go to the log only,
 * never to the response, because they can contain internals or secrets.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  // Plain PinoLogger + setContext instead of @InjectPinoLogger: that decorator depends on
  // import order and breaks when this file is imported after the logger module.
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(AllExceptionsFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const { status, error } = toApiError(exception);

    // Inside a request, pino-http already adds correlationId to every log line.
    if (status >= 500) {
      this.logger.error(
        { err: exception },
        'Request failed with an unexpected error',
      );
    } else if (!reachedRequestLogger(req)) {
      // Rejected before the request logger ran (for example invalid JSON), so nothing else logs it.
      this.logger.warn(
        {
          correlationId: req.id,
          method: req.method,
          url: req.originalUrl,
          statusCode: status,
          code: error.code,
        },
        'Request rejected before routing',
      );
    }
    res.status(status).json({ error, correlationId: req.id });
  }
}

// pino-http sets req.log when its middleware runs.
function reachedRequestLogger(req: Request): boolean {
  return (req as Partial<Request>).log !== undefined;
}

export function toApiError(exception: unknown): {
  status: number;
  error: ApiErrorBody;
} {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    if (isApiErrorBody(response)) return { status, error: response };
    return {
      status,
      error: {
        code: CODE_BY_STATUS[status] ?? ErrorCode.BadRequest,
        message: messageOf(response) ?? exception.message,
      },
    };
  }

  // Business rule violations from the domain. Their messages are written by us and safe to show.
  if (exception instanceof DomainError) {
    const details = detailsOf(exception.details);
    return {
      status: httpStatusForDomainError(exception.code),
      error: details.length
        ? { code: exception.code, message: exception.message, details }
        : { code: exception.code, message: exception.message },
    };
  }

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    error: { code: ErrorCode.InternalError, message: 'Internal server error' },
  };
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ApiErrorBody).code === 'string' &&
    typeof (value as ApiErrorBody).message === 'string'
  );
}

// Nest's built-in exceptions respond with { statusCode, message, error }.
function messageOf(response: string | object): string | undefined {
  if (typeof response === 'string') return response;
  const message = (response as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}

// Simple domain details ({ paymentId: "..." }) become { field, message } entries.
function detailsOf(
  details: Record<string, unknown> | undefined,
): Array<{ field: string; message: string }> {
  return Object.entries(details ?? {})
    .filter(
      ([, value]) =>
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean',
    )
    .map(([field, value]) => ({ field, message: String(value) }));
}
