import { DomainError } from '../../../shared/domain/domain-error.js';

export const PAYMENT_STATUSES = [
  'CREATED',
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'REQUIRES_REVIEW',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * Every allowed status change, exactly as in docs/SPEC.md section 5. Anything not listed is refused.
 * The methods on Payment decide which change applies; this table is the last line of defence.
 */
export const ALLOWED_TRANSITIONS: Readonly<
  Record<PaymentStatus, readonly PaymentStatus[]>
> = {
  CREATED: ['PENDING', 'CANCELLED'],
  PENDING: ['SUCCEEDED', 'FAILED', 'EXPIRED', 'CANCELLED', 'REQUIRES_REVIEW'],
  SUCCEEDED: ['PARTIALLY_REFUNDED', 'REFUNDED', 'REQUIRES_REVIEW'],
  PARTIALLY_REFUNDED: ['PARTIALLY_REFUNDED', 'REFUNDED', 'REQUIRES_REVIEW'],
  REFUNDED: ['REQUIRES_REVIEW'],
  // A failed or expired payment can get a new attempt, receive a late success, or need review.
  FAILED: ['PENDING', 'SUCCEEDED', 'REQUIRES_REVIEW'],
  EXPIRED: ['PENDING', 'SUCCEEDED', 'REQUIRES_REVIEW'],
  // Paid after cancel: money may have moved, so a human must look.
  CANCELLED: ['REQUIRES_REVIEW'],
  // Only an admin action leaves review.
  REQUIRES_REVIEW: ['SUCCEEDED', 'CANCELLED', 'REFUNDED'],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (!canTransition(from, to)) {
    throw new DomainError(
      'INVALID_STATUS_TRANSITION',
      `A payment cannot go from ${from} to ${to}`,
      { from, to },
    );
  }
}
