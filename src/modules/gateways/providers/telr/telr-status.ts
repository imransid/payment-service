import type { NormalizedPaymentStatus } from '../../application/payment-provider.port.js';

// Order status codes from docs.telr.com, reference/authorisation-response-codes.
// Only the "check" answer decides a payment; the webhook only triggers a check.
const ORDER_STATUS: Record<string, NormalizedPaymentStatus> = {
  '1': 'PENDING', // Pending
  '2': 'ON_HOLD', // Authorised: not captured (an AUTH, or a SALE placed on hold)
  '3': 'SUCCEEDED', // Paid: captured SALE, not on hold
  '4': 'PENDING', // Payment Requested
  '-1': 'EXPIRED', // Expired
  '-2': 'CANCELLED', // Cancelled
  '-3': 'FAILED', // Declined
  '-4': 'PENDING', // Replaced: not explained by Telr, so never decided on
};

/** Unknown or missing codes stay PENDING: we never decide on a value we do not know. */
export function mapTelrOrderStatus(code: string): NormalizedPaymentStatus {
  return ORDER_STATUS[code] ?? 'PENDING';
}
