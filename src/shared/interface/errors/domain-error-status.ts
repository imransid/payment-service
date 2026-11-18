import { HttpStatus } from '@nestjs/common';

// HTTP status for domain error codes that are not 422 and not *_NOT_FOUND. The domain never knows
// about HTTP; this table is the one place where business errors become status codes.
const STATUS_BY_CODE: Record<string, number> = {
  // State conflicts: the request is fine, but the current state does not allow it.
  INVALID_STATUS_TRANSITION: HttpStatus.CONFLICT,
  CONCURRENT_MODIFICATION: HttpStatus.CONFLICT,
  TOO_MANY_ACTIVE_API_KEYS: HttpStatus.CONFLICT,
  API_KEY_ALREADY_ROTATING: HttpStatus.CONFLICT,
  API_KEY_NOT_ACTIVE: HttpStatus.CONFLICT,
  API_KEY_ALREADY_REVOKED: HttpStatus.CONFLICT,
  CLIENT_APP_HAS_PAYMENTS: HttpStatus.CONFLICT,
  RETURN_ORIGIN_ALREADY_ADDED: HttpStatus.CONFLICT,
  GATEWAY_CONNECTION_IN_USE: HttpStatus.CONFLICT,
  GATEWAY_ACCOUNT_CHANGE_NOT_ALLOWED: HttpStatus.CONFLICT,
  DUPLICATE_EXTERNAL_ORDER_ID: HttpStatus.CONFLICT,
  ATTEMPT_ALREADY_PENDING: HttpStatus.CONFLICT,
  PAYMENT_NOT_REFUNDABLE: HttpStatus.CONFLICT,
  PAYMENT_NOT_IN_REVIEW: HttpStatus.CONFLICT,
  REFUND_NOT_PENDING: HttpStatus.CONFLICT,
  PAYMENT_NOT_RETRYABLE: HttpStatus.CONFLICT,
  // The gateway did not create a checkout (the payment was still saved).
  PROVIDER_UNAVAILABLE: HttpStatus.BAD_GATEWAY,
  // Outbound webhooks.
  NO_WEBHOOK_ENDPOINT: HttpStatus.CONFLICT,
  WEBHOOK_ENDPOINT_DISABLED: HttpStatus.CONFLICT,
  // Inbound webhooks.
  INVALID_WEBHOOK_SIGNATURE: HttpStatus.UNAUTHORIZED,
  INVALID_WEBHOOK_PAYLOAD: HttpStatus.BAD_REQUEST,
  ADMIN_ACTOR_REQUIRED: HttpStatus.BAD_REQUEST,
  WEBHOOK_CONFIRMATION_FAILED: HttpStatus.SERVICE_UNAVAILABLE,
};

/** 404 for any *_NOT_FOUND code, the table above for known codes, 422 for every other broken rule. */
export function httpStatusForDomainError(code: string): number {
  if (STATUS_BY_CODE[code] !== undefined) return STATUS_BY_CODE[code];
  if (code.endsWith('_NOT_FOUND')) return HttpStatus.NOT_FOUND;
  return HttpStatus.UNPROCESSABLE_ENTITY;
}
