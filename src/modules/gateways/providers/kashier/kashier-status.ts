import type { NormalizedPaymentStatus } from '../../application/payment-provider.port.js';

// Kashier session statuses, from the OpenAPI SessionStatus enum:
// "A session starts CREATED, becomes OPENED when the customer lands on the payment page,
//  PENDING while an attempt is in flight, and then settles into one of the final states."
// https://developers.kashier.io/openapi.yaml (components.schemas.SessionStatus)
const SESSION_STATUS_MAP: Record<string, NormalizedPaymentStatus> = {
  CREATED: 'PENDING',
  OPENED: 'PENDING',
  PENDING: 'PENDING',
  // Authorized but not captured: no money moved yet. Sessions here use direct capture.
  AUTHORIZED: 'PENDING',
  // Paid. Later refund states still mean the payment itself succeeded; our refunds track the rest.
  PAID: 'SUCCEEDED',
  REFUND_PENDING: 'SUCCEEDED',
  PARTIALLY_REFUNDED: 'SUCCEEDED',
  REFUNDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  REJECTED: 'FAILED',
  EXPIRED: 'EXPIRED',
  // Ended without money moving (or money returned before capture).
  ABANDONED: 'CANCELLED',
  VOIDED: 'CANCELLED',
  REVERSED: 'CANCELLED',
};

/**
 * Translates a Kashier session status into our own words. Unknown values count as PENDING:
 * never succeed or fail on a word we do not know; reconciliation will ask again later.
 */
export function mapKashierSessionStatus(
  status: string,
): NormalizedPaymentStatus {
  return SESSION_STATUS_MAP[status] ?? 'PENDING';
}

export const KNOWN_KASHIER_SESSION_STATUSES = Object.keys(SESSION_STATUS_MAP);
