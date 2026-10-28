import { DomainError } from '../../../../shared/domain/domain-error.js';
import { validateKashierCredentials } from './kashier-credentials.js';

const VALID = {
  secretKey: 'test-secret-placeholder',
  apiKey: 'test-api-key-placeholder',
  merchantId: 'MID-123-456',
};

describe('validateKashierCredentials', () => {
  it('accepts the three fields and trims them', () => {
    expect(
      validateKashierCredentials({ ...VALID, merchantId: ' MID-1-2 ' }),
    ).toEqual({
      ...VALID,
      merchantId: 'MID-1-2',
    });
  });

  it.each([
    [null],
    ['a string'],
    [{ ...VALID, secretKey: '' }],
    [{ ...VALID, apiKey: undefined }],
    [{ ...VALID, merchantId: '123-456' }],
    [{ ...VALID, merchantId: 'MID-abc-1' }],
    [{ ...VALID, extra: 'x' }],
  ])('rejects %j', (input) => {
    expect(() => validateKashierCredentials(input)).toThrow(DomainError);
  });

  it('never repeats a credential value in the error', () => {
    try {
      validateKashierCredentials({
        ...VALID,
        merchantId: 'SECRET-LOOKING-VALUE',
      });
    } catch (error) {
      expect((error as Error).message).not.toContain('SECRET-LOOKING-VALUE');
      return;
    }
    throw new Error('expected an error');
  });
});
