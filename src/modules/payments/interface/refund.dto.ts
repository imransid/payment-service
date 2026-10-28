import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { PaymentDto, PaymentRefundDto } from './payment.dto.js';

export class CreateRefundDto {
  /** Minor units to refund (2500 = 25.00 EGP). Leave out to refund everything still refundable. */
  @ApiPropertyOptional({ example: 2500, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  amount?: number;

  /** Why, for your records and the gateway. */
  @ApiPropertyOptional({
    example: 'Customer returned one item',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class CreateRefundResponseDto {
  @ApiProperty({ example: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f' })
  refundId: string;

  /**
   * SUCCEEDED: the money is on its way back. FAILED: nothing moved (see refund.failureMessage).
   * PENDING: the gateway has not confirmed yet; the amount stays reserved, and you get a
   * payment.refunded or payment.refund_failed webhook once it is settled.
   */
  @ApiProperty({
    example: 'SUCCEEDED',
    enum: ['PENDING', 'SUCCEEDED', 'FAILED'],
  })
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';

  @ApiProperty({ type: PaymentRefundDto })
  refund: PaymentRefundDto;

  /** The payment after the refund (status, refundedAmount, refundableAmount). */
  @ApiProperty({ type: PaymentDto })
  payment: PaymentDto;
}
