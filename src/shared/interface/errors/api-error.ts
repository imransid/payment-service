import { HttpException } from '@nestjs/common';

/** Error codes shared by every module. Client apps may branch on them, so never rename one. */
export const ErrorCode = {
  BadRequest: 'BAD_REQUEST',
  ValidationFailed: 'VALIDATION_FAILED',
  InvalidJson: 'INVALID_JSON',
  Unauthorized: 'UNAUTHORIZED',
  Forbidden: 'FORBIDDEN',
  NotFound: 'NOT_FOUND',
  Conflict: 'CONFLICT',
  PayloadTooLarge: 'PAYLOAD_TOO_LARGE',
  UnprocessableEntity: 'UNPROCESSABLE_ENTITY',
  TooManyRequests: 'TOO_MANY_REQUESTS',
  InternalError: 'INTERNAL_ERROR',
  ProviderUnavailable: 'PROVIDER_UNAVAILABLE',
  ServiceUnavailable: 'SERVICE_UNAVAILABLE',
} as const;

export interface ErrorDetail {
  field?: string;
  message: string;
}

/** The "error" part of every error response. */
export interface ApiErrorBody {
  code: string;
  message: string;
  details?: ErrorDetail[];
}

/**
 * Throw this to return our error shape with a specific code,
 * for example new ApiException(404, 'PAYMENT_NOT_FOUND', 'Payment not found').
 */
export class ApiException extends HttpException {
  constructor(
    status: number,
    code: string,
    message: string,
    details?: ErrorDetail[],
  ) {
    const body: ApiErrorBody = details?.length
      ? { code, message, details }
      : { code, message };
    super(body, status);
  }
}
