import {
  maskCardNumbers,
  maskCardNumbersInText,
  passesLuhn,
} from './card-number-mask.js';

// Public test card numbers only.
const KASHIER_TEST_CARD = '5123450000000008';
const VISA_TEST_CARD = '4111111111111111';

describe('passesLuhn', () => {
  it('accepts real test card numbers', () => {
    expect(passesLuhn(KASHIER_TEST_CARD)).toBe(true);
    expect(passesLuhn(VISA_TEST_CARD)).toBe(true);
  });

  it('rejects a number with a wrong check digit', () => {
    expect(passesLuhn('4111111111111112')).toBe(false);
  });
});

describe('maskCardNumbersInText', () => {
  it('masks a card number and keeps the last 4 digits', () => {
    expect(maskCardNumbersInText(`paid with ${KASHIER_TEST_CARD}`)).toBe(
      'paid with [CARD ****0008]',
    );
  });

  it('masks card numbers written with spaces or dashes', () => {
    expect(maskCardNumbersInText('5123 4500 0000 0008')).toBe(
      '[CARD ****0008]',
    );
    expect(maskCardNumbersInText('4111-1111-1111-1111')).toBe(
      '[CARD ****1111]',
    );
  });

  it('leaves digit runs that fail the Luhn check alone (order ids, timestamps)', () => {
    expect(maskCardNumbersInText('order 1653481557813')).toBe(
      'order 1653481557813',
    );
  });

  it('leaves short numbers, long ids and UUIDs alone', () => {
    const text =
      'amount 10000, id 12345678901234567890123, ref 9ad06b17-755b-4e21-9774-aff3e2726ac9';
    expect(maskCardNumbersInText(text)).toBe(text);
  });
});

describe('maskCardNumbers', () => {
  it('masks inside nested objects and arrays without changing the input', () => {
    const input = {
      payment: { note: `card ${VISA_TEST_CARD}` },
      lines: [KASHIER_TEST_CARD, 'ok'],
    };

    expect(maskCardNumbers(input)).toEqual({
      payment: { note: 'card [CARD ****1111]' },
      lines: ['[CARD ****0008]', 'ok'],
    });
    expect(input.payment.note).toBe(`card ${VISA_TEST_CARD}`);
  });

  it('returns class instances untouched', () => {
    const error = new Error(`failed for ${KASHIER_TEST_CARD}`);

    expect(maskCardNumbers({ err: error })).toEqual({ err: error });
  });
});
