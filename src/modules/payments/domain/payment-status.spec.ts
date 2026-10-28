import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  assertTransition,
  canTransition,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from './payment-status.js';

// Copied by hand from docs/SPEC.md section 5, on purpose: if someone edits the table in code,
// this test fails until the spec and the test agree.
const SPEC_ALLOWED: ReadonlyArray<[PaymentStatus, PaymentStatus]> = [
  ['CREATED', 'PENDING'],
  ['CREATED', 'CANCELLED'],
  ['PENDING', 'SUCCEEDED'],
  ['PENDING', 'FAILED'],
  ['PENDING', 'EXPIRED'],
  ['PENDING', 'CANCELLED'],
  ['PENDING', 'REQUIRES_REVIEW'],
  ['SUCCEEDED', 'PARTIALLY_REFUNDED'],
  ['SUCCEEDED', 'REFUNDED'],
  ['SUCCEEDED', 'REQUIRES_REVIEW'],
  ['PARTIALLY_REFUNDED', 'PARTIALLY_REFUNDED'],
  ['PARTIALLY_REFUNDED', 'REFUNDED'],
  ['PARTIALLY_REFUNDED', 'REQUIRES_REVIEW'],
  ['REFUNDED', 'REQUIRES_REVIEW'],
  ['FAILED', 'PENDING'],
  ['FAILED', 'SUCCEEDED'],
  ['FAILED', 'REQUIRES_REVIEW'],
  ['EXPIRED', 'PENDING'],
  ['EXPIRED', 'SUCCEEDED'],
  ['EXPIRED', 'REQUIRES_REVIEW'],
  ['CANCELLED', 'REQUIRES_REVIEW'],
  ['REQUIRES_REVIEW', 'SUCCEEDED'],
  ['REQUIRES_REVIEW', 'CANCELLED'],
  ['REQUIRES_REVIEW', 'REFUNDED'],
];

const allowed = new Set(SPEC_ALLOWED.map(([from, to]) => `${from}->${to}`));
const allPairs = PAYMENT_STATUSES.flatMap((from) =>
  PAYMENT_STATUSES.map((to) => [from, to] as const),
);

describe('payment status transitions', () => {
  it.each(allPairs.filter(([from, to]) => allowed.has(`${from}->${to}`)))(
    'allows %s -> %s',
    (from, to) => {
      expect(canTransition(from, to)).toBe(true);
      expect(() => assertTransition(from, to)).not.toThrow();
    },
  );

  it.each(allPairs.filter(([from, to]) => !allowed.has(`${from}->${to}`)))(
    'forbids %s -> %s',
    (from, to) => {
      expect(canTransition(from, to)).toBe(false);
      expect(() => assertTransition(from, to)).toThrow(DomainError);
    },
  );

  it('covers all 81 pairs', () => {
    expect(allPairs).toHaveLength(81);
  });
});
