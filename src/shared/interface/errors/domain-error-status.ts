import { HttpStatus } from '@nestjs/common';

// HTTP status for domain error codes that are not 422. The domain never knows about HTTP;
// this table is the one place where business errors become status codes.
const STATUS_BY_CODE: Record<string, number> = {
  INVALID_STATUS_TRANSITION: HttpStatus.CONFLICT,
  CONCURRENT_MODIFICATION: HttpStatus.CONFLICT,
};

/** 404 for any *_NOT_FOUND code, the table above for known codes, 422 for every other broken rule. */
export function httpStatusForDomainError(code: string): number {
  if (STATUS_BY_CODE[code] !== undefined) return STATUS_BY_CODE[code];
  if (code.endsWith('_NOT_FOUND')) return HttpStatus.NOT_FOUND;
  return HttpStatus.UNPROCESSABLE_ENTITY;
}

/** Lets modules add their own codes (called once at import time). */
export function registerDomainErrorStatus(code: string, status: number): void {
  STATUS_BY_CODE[code] = status;
}
