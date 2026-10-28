import { HttpStatus } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ApiException, ErrorCode } from './api-error.js';

/**
 * Express error handler placed right after the JSON body parser.
 * It replaces body-parser errors with our own ApiException and a fixed message.
 * Without it, Nest turns invalid JSON into a plain 400 whose message quotes part of the body,
 * and the filter cannot tell it apart from other 400s.
 */
export function bodyParserErrorsMiddleware(
  error: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  next(toApiException(error));
}

function toApiException(error: unknown): unknown {
  if (!isBodyParserError(error)) return error;

  switch (error.type) {
    case 'entity.parse.failed':
      return new ApiException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.InvalidJson,
        'Request body is not valid JSON',
      );
    case 'entity.too.large':
      return new ApiException(
        HttpStatus.PAYLOAD_TOO_LARGE,
        ErrorCode.PayloadTooLarge,
        'Request body is too large',
      );
    default:
      return new ApiException(
        error.status < 500 ? error.status : HttpStatus.BAD_REQUEST,
        ErrorCode.BadRequest,
        'Request body could not be read',
      );
  }
}

// body-parser errors carry a string "type" (for example entity.too.large) and an HTTP status.
function isBodyParserError(
  value: unknown,
): value is Error & { type: string; status: number } {
  return (
    value instanceof Error &&
    typeof (value as { type?: unknown }).type === 'string' &&
    typeof (value as { status?: unknown }).status === 'number'
  );
}
