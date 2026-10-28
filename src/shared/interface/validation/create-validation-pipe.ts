import {
  HttpStatus,
  ValidationPipe,
  type ValidationError,
} from '@nestjs/common';
import {
  ApiException,
  ErrorCode,
  type ErrorDetail,
} from '../errors/api-error.js';

/**
 * The global ValidationPipe. Every request DTO goes through it.
 * whitelist drops unknown fields, forbidNonWhitelisted turns them into a 400 instead,
 * so a typo like "ammount" fails loudly rather than being ignored.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) =>
      new ApiException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.ValidationFailed,
        'Request validation failed',
        flattenValidationErrors(errors),
      ),
  });
}

/** One detail per broken rule, with nested fields as dotted paths (customer.email). */
export function flattenValidationErrors(
  errors: ValidationError[],
  parentPath?: string,
): ErrorDetail[] {
  return errors.flatMap((error) => {
    const field = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;
    const own = Object.values(error.constraints ?? {}).map((message) => ({
      field,
      message,
    }));
    return [...own, ...flattenValidationErrors(error.children ?? [], field)];
  });
}
