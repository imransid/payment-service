import { Currency } from './currency.js';
import { DomainError } from './domain-error.js';
import { Money } from './money.js';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : 'NOT_A_DOMAIN_ERROR';
  }
  return undefined;
}

describe('Money', () => {
  describe('ofMinor', () => {
    it('keeps the integer amount and currency', () => {
      const money = Money.ofMinor(10000, 'EGP');
      expect(money.amountMinor).toBe(10000);
      expect(money.currency.code).toBe('EGP');
    });

    it('accepts zero', () => {
      expect(Money.ofMinor(0, 'EGP').isZero()).toBe(true);
    });

    it.each([1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
      'rejects %s (not a safe, non-negative integer)',
      (amount) => {
        expect(codeOf(() => Money.ofMinor(amount, 'EGP'))).toBe(
          'INVALID_AMOUNT',
        );
      },
    );

    it('rejects an invalid currency', () => {
      expect(codeOf(() => Money.ofMinor(100, 'XYZ'))).toBe('INVALID_CURRENCY');
    });
  });

  describe('fromMajorString and toMajorString', () => {
    it.each([
      ['100.00', 'EGP', 10000],
      ['100', 'EGP', 10000],
      ['1', 'EGP', 100],
      ['0.5', 'EGP', 50],
      ['0.05', 'EGP', 5],
      ['12.30', 'USD', 1230],
      ['1500', 'JPY', 1500],
      ['1.250', 'KWD', 1250],
      ['10.500', 'EGP', 1050],
    ])('parses "%s" %s as %i minor units', (value, currency, minor) => {
      expect(Money.fromMajorString(value, currency).amountMinor).toBe(minor);
    });

    it.each(['1.234', '1,00', '-1', 'abc', '', '1.', '.5'])(
      'rejects "%s" for EGP',
      (value) => {
        expect(codeOf(() => Money.fromMajorString(value, 'EGP'))).toBe(
          'INVALID_AMOUNT',
        );
      },
    );

    it('rejects decimals on a currency without minor units', () => {
      expect(codeOf(() => Money.fromMajorString('10.5', 'JPY'))).toBe(
        'INVALID_AMOUNT',
      );
    });

    it.each([
      [10000, 'EGP', '100.00'],
      [5, 'EGP', '0.05'],
      [0, 'EGP', '0.00'],
      [1500, 'JPY', '1500'],
      [1250, 'KWD', '1.250'],
    ])('formats %i %s as "%s"', (minor, currency, expected) => {
      expect(Money.ofMinor(minor, currency).toMajorString()).toBe(expected);
    });

    it('round-trips without losing a single minor unit', () => {
      for (const minor of [0, 1, 9, 10, 99, 100, 101, 123456789]) {
        const money = Money.ofMinor(minor, 'EGP');
        expect(
          Money.fromMajorString(money.toMajorString(), 'EGP').equals(money),
        ).toBe(true);
      }
    });
  });

  describe('arithmetic', () => {
    const egp = (minor: number) => Money.ofMinor(minor, 'EGP');

    it('adds exactly (no floating point drift)', () => {
      expect(egp(10).add(egp(20)).amountMinor).toBe(30);
    });

    it('subtracts down to zero', () => {
      expect(egp(100).subtract(egp(100)).isZero()).toBe(true);
    });

    it('refuses to go below zero', () => {
      expect(codeOf(() => egp(100).subtract(egp(101)))).toBe('NEGATIVE_AMOUNT');
    });

    it('refuses to mix currencies', () => {
      const usd = Money.ofMinor(100, 'USD');
      expect(codeOf(() => egp(100).add(usd))).toBe('CURRENCY_MISMATCH');
      expect(codeOf(() => egp(100).subtract(usd))).toBe('CURRENCY_MISMATCH');
      expect(codeOf(() => egp(100).isGreaterThan(usd))).toBe(
        'CURRENCY_MISMATCH',
      );
    });

    it('compares amounts', () => {
      expect(egp(101).isGreaterThan(egp(100))).toBe(true);
      expect(egp(100).isGreaterThan(egp(100))).toBe(false);
    });

    it('is equal only with the same amount and currency', () => {
      expect(egp(100).equals(egp(100))).toBe(true);
      expect(egp(100).equals(egp(101))).toBe(false);
      expect(egp(100).equals(Money.ofMinor(100, 'USD'))).toBe(false);
    });

    it('never changes the original (immutable)', () => {
      const original = egp(100);
      original.add(egp(50));
      expect(original.amountMinor).toBe(100);
    });
  });

  it('prints amount and currency', () => {
    expect(Money.ofMinor(10000, Currency.of('EGP')).toString()).toBe(
      '100.00 EGP',
    );
  });
});
