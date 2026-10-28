import { NotFoundException } from '@nestjs/common';
import { ApiException } from '../errors/api-error.js';
import { toApiError } from './all-exceptions.filter.js';

describe('toApiError', () => {
  it('keeps the code, message and details of an ApiException', () => {
    const exception = new ApiException(
      404,
      'PAYMENT_NOT_FOUND',
      'Payment not found',
      [{ field: 'id', message: 'No payment with this id' }],
    );

    expect(toApiError(exception)).toEqual({
      status: 404,
      error: {
        code: 'PAYMENT_NOT_FOUND',
        message: 'Payment not found',
        details: [{ field: 'id', message: 'No payment with this id' }],
      },
    });
  });

  it("maps Nest's built-in exceptions to a code from their status", () => {
    expect(toApiError(new NotFoundException('Cannot GET /nope'))).toEqual({
      status: 404,
      error: { code: 'NOT_FOUND', message: 'Cannot GET /nope' },
    });
  });

  it('hides the message of unexpected errors, because it can contain secrets', () => {
    const result = toApiError(
      new Error('connect failed for postgres://payments:hunter2@db'),
    );

    expect(result).toEqual({
      status: 500,
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('treats thrown non-errors as unexpected errors', () => {
    expect(toApiError('boom').status).toBe(500);
  });
});
