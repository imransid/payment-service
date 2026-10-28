import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { ErrorCode } from '../errors/api-error.js';
import { ErrorResponseDto } from '../dto/error-response.dto.js';

const STANDARD_ERRORS = {
  400: {
    description: 'The request is malformed or failed validation.',
    code: ErrorCode.ValidationFailed,
    message: 'Request validation failed',
  },
  401: {
    description: 'The API key is missing or invalid.',
    code: ErrorCode.Unauthorized,
    message: 'Missing or invalid API key',
  },
  403: {
    description: 'The key is valid but not allowed to do this.',
    code: ErrorCode.Forbidden,
    message: 'Not allowed',
  },
  404: {
    description: 'Not found, or it belongs to another client app.',
    code: ErrorCode.NotFound,
    message: 'Not found',
  },
  409: {
    description: 'Conflicts with the current state.',
    code: ErrorCode.Conflict,
    message: 'Conflict with the current state',
  },
  422: {
    description: 'Understood, but cannot be processed as sent.',
    code: ErrorCode.UnprocessableEntity,
    message: 'Cannot be processed',
  },
  429: {
    description: 'Too many requests. Slow down and retry later.',
    code: ErrorCode.TooManyRequests,
    message: 'Too many requests',
  },
  500: {
    description:
      'Unexpected server error. Quote the correlationId when reporting it.',
    code: ErrorCode.InternalError,
    message: 'Internal server error',
  },
  502: {
    description:
      'The payment gateway failed or did not answer. Safe to retry later.',
    code: ErrorCode.ProviderUnavailable,
    message: 'The payment gateway is not available',
  },
  503: {
    description: 'A dependency (for example the database) is down.',
    code: ErrorCode.ServiceUnavailable,
    message: 'Service unavailable',
  },
} as const;

export type StandardErrorStatus = Exclude<
  keyof typeof STANDARD_ERRORS,
  429 | 500
>;

const EXAMPLE_CORRELATION_ID = '3f2c9a4e-8d1b-4c6f-9e2a-5b7d0c1e4f6a';

/**
 * Documents error responses with the shared ErrorResponseDto in one line:
 * @ApiStandardErrors(400, 401, 404). 429 and 500 are always added: every request is rate
 * limited (RateLimitGuard), and any endpoint can fail.
 */
export function ApiStandardErrors(
  ...statuses: StandardErrorStatus[]
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ...[...statuses, 429 as const, 500 as const].map((status) => {
      const { description, code, message } = STANDARD_ERRORS[status];
      return ApiResponse({
        status,
        description,
        type: ErrorResponseDto,
        example: {
          error: { code, message },
          correlationId: EXAMPLE_CORRELATION_ID,
        },
      });
    }),
  );
}
