import { Type } from 'class-transformer';
import { IsEmail, IsInt, Min, ValidateNested } from 'class-validator';
import { ApiException, type ApiErrorBody } from '../errors/api-error.js';
import { createValidationPipe } from './create-validation-pipe.js';

class CustomerDto {
  @IsEmail()
  email: string;
}

class CreateThingDto {
  @IsInt()
  @Min(1)
  amount: number;

  @ValidateNested()
  @Type(() => CustomerDto)
  customer: CustomerDto;
}

const metadata = { type: 'body' as const, metatype: CreateThingDto };

async function validationError(body: unknown): Promise<ApiErrorBody> {
  try {
    await createValidationPipe().transform(body, metadata);
  } catch (error) {
    expect(error).toBeInstanceOf(ApiException);
    expect((error as ApiException).getStatus()).toBe(400);
    return (error as ApiException).getResponse() as ApiErrorBody;
  }
  throw new Error('Expected validation to fail');
}

describe('createValidationPipe', () => {
  it('returns a valid body as a class instance', async () => {
    const result: unknown = await createValidationPipe().transform(
      { amount: 10000, customer: { email: 'customer@example.com' } },
      metadata,
    );

    expect(result).toBeInstanceOf(CreateThingDto);
  });

  it('lists every broken rule, with nested fields as dotted paths', async () => {
    const error = await validationError({
      amount: 0,
      customer: { email: 'nope' },
    });

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'amount' }),
        expect.objectContaining({ field: 'customer.email' }),
      ]),
    );
  });

  it('rejects unknown fields instead of silently dropping them', async () => {
    const error = await validationError({
      amount: 10000,
      ammount: 10000,
      customer: { email: 'customer@example.com' },
    });

    expect(error.details).toEqual([
      { field: 'ammount', message: 'property ammount should not exist' },
    ]);
  });
});
