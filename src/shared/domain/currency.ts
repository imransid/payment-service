import { DomainError } from './domain-error.js';

// ISO 4217 minor units for every currency that does not use 2 decimals.
// Written out on purpose instead of asking Intl: Intl follows CLDR display rules,
// which differ from ISO 4217 for a few currencies (for example IQD), and money must follow ISO.
const MINOR_UNITS_EXCEPTIONS: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  CLF: 4,
  UYW: 4,
};

// Codes Node knows from its ICU data. Used only to reject made-up codes like "ABC".
const KNOWN_CODES = new Set(Intl.supportedValuesOf('currency'));

/** An ISO 4217 currency code plus how many decimals its smallest unit has (EGP: 2, so 1 EGP = 100). */
export class Currency {
  private constructor(
    readonly code: string,
    readonly minorUnits: number,
  ) {}

  static of(code: string): Currency {
    if (!/^[A-Z]{3}$/.test(code) || !KNOWN_CODES.has(code)) {
      throw new DomainError(
        'INVALID_CURRENCY',
        `"${code}" is not an ISO 4217 currency code`,
      );
    }
    return new Currency(code, MINOR_UNITS_EXCEPTIONS[code] ?? 2);
  }

  equals(other: Currency): boolean {
    return this.code === other.code;
  }

  toString(): string {
    return this.code;
  }
}
