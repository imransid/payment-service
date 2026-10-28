import { Currency } from './currency.js';
import { DomainError } from './domain-error.js';

/**
 * An amount of money in integer minor units (10000 = 100.00 EGP) plus its currency.
 * Never a float: 0.1 + 0.2 is not 0.3 in floating point, and money must add up exactly.
 * Immutable: every operation returns a new Money.
 */
export class Money {
  private constructor(
    readonly amountMinor: number,
    readonly currency: Currency,
  ) {}

  static ofMinor(amountMinor: number, currency: Currency | string): Money {
    if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
      throw new DomainError(
        'INVALID_AMOUNT',
        'Amount must be a whole number of minor units, zero or more',
        { amountMinor },
      );
    }
    return new Money(amountMinor, toCurrency(currency));
  }

  static zero(currency: Currency | string): Money {
    return Money.ofMinor(0, currency);
  }

  /**
   * Parses a decimal string such as "100.00" or "1" (the format gateways like Kashier use).
   * Rejects more decimals than the currency allows, unless they are trailing zeros.
   */
  static fromMajorString(value: string, currency: Currency | string): Money {
    const target = toCurrency(currency);
    const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (!match) {
      throw new DomainError(
        'INVALID_AMOUNT',
        `"${value}" is not a decimal amount`,
      );
    }
    const [, whole = '0', rawFraction = ''] = match;
    const fraction = rawFraction.replace(/0+$/, '');
    if (fraction.length > target.minorUnits) {
      throw new DomainError(
        'INVALID_AMOUNT',
        `"${value}" has more decimals than ${target.code} allows (${target.minorUnits})`,
      );
    }
    const digits = whole + fraction.padEnd(target.minorUnits, '0');
    return Money.ofMinor(Number(digits), target);
  }

  /** "100.00" for 10000 EGP. Always shows exactly the currency's number of decimals. */
  toMajorString(): string {
    const { minorUnits } = this.currency;
    if (minorUnits === 0) return String(this.amountMinor);
    const padded = String(this.amountMinor).padStart(minorUnits + 1, '0');
    return `${padded.slice(0, -minorUnits)}.${padded.slice(-minorUnits)}`;
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.ofMinor(this.amountMinor + other.amountMinor, this.currency);
  }

  /** Throws if the result would be negative: a balance below zero is always a bug. */
  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    if (other.amountMinor > this.amountMinor) {
      throw new DomainError(
        'NEGATIVE_AMOUNT',
        `Cannot subtract ${other.toString()} from ${this.toString()}`,
      );
    }
    return Money.ofMinor(this.amountMinor - other.amountMinor, this.currency);
  }

  isZero(): boolean {
    return this.amountMinor === 0;
  }

  isGreaterThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.amountMinor > other.amountMinor;
  }

  /** Same amount and same currency. Different currencies are simply not equal (no error). */
  equals(other: Money): boolean {
    return (
      this.currency.equals(other.currency) &&
      this.amountMinor === other.amountMinor
    );
  }

  toString(): string {
    return `${this.toMajorString()} ${this.currency.code}`;
  }

  private assertSameCurrency(other: Money): void {
    if (!this.currency.equals(other.currency)) {
      throw new DomainError(
        'CURRENCY_MISMATCH',
        `Cannot combine ${this.currency.code} with ${other.currency.code}`,
      );
    }
  }
}

function toCurrency(currency: Currency | string): Currency {
  return typeof currency === 'string' ? Currency.of(currency) : currency;
}
