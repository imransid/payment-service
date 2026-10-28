import { DomainError } from '../../../shared/domain/domain-error.js';
import { assertRefundSupported } from './refund-policy.js';

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : 'NOT_A_DOMAIN_ERROR';
  }
  return undefined;
}

describe('assertRefundSupported', () => {
  it.each([
    [{ refunds: true, partialRefunds: true }, false, undefined],
    [{ refunds: true, partialRefunds: true }, true, undefined],
    [{ refunds: true, partialRefunds: false }, false, undefined],
    [
      { refunds: true, partialRefunds: false },
      true,
      'PARTIAL_REFUND_NOT_SUPPORTED',
    ],
    [
      { refunds: false, partialRefunds: false },
      false,
      'REFUND_NOT_SUPPORTED_BY_PROVIDER',
    ],
    [
      { refunds: false, partialRefunds: true },
      true,
      'REFUND_NOT_SUPPORTED_BY_PROVIDER',
    ],
  ])('%o, partial: %s -> %s', (capabilities, isPartial, expected) => {
    expect(
      codeOf(() => assertRefundSupported(capabilities, 'kashier', isPartial)),
    ).toBe(expected);
  });
});
