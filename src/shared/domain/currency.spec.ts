import { Currency } from './currency.js';
import { DomainError } from './domain-error.js';

describe('Currency', () => {
  it.each([
    ['EGP', 2],
    ['USD', 2],
    ['EUR', 2],
    ['GBP', 2],
    ['JPY', 0],
    ['KWD', 3],
    ['IQD', 3],
  ])('knows %s has %i minor units', (code, minorUnits) => {
    expect(Currency.of(code).minorUnits).toBe(minorUnits);
  });

  it.each(['egp', 'EG', 'EGPP', 'ABC', '', '1EG'])('rejects "%s"', (code) => {
    expect(() => Currency.of(code)).toThrow(DomainError);
    expect(() => Currency.of(code)).toThrow(/ISO 4217/);
  });

  it('compares by code', () => {
    expect(Currency.of('EGP').equals(Currency.of('EGP'))).toBe(true);
    expect(Currency.of('EGP').equals(Currency.of('USD'))).toBe(false);
  });
});
