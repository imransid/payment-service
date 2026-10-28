import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../shared/interface/dto/pagination.dto.js';
import {
  PAYMENT_STATUSES,
  type PaymentStatus,
} from '../domain/payment-status.js';
import {
  PaymentAttemptDto,
  PaymentDto,
  PaymentRefundDto,
} from './payment.dto.js';

const REVIEW_TARGETS = ['SUCCEEDED', 'CANCELLED', 'REFUNDED'] as const;
const REFUND_OUTCOMES = ['SUCCEEDED', 'FAILED'] as const;

export class AdminListPaymentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  clientAppId?: string;

  /** REQUIRES_REVIEW lists the payments waiting for an admin decision. */
  @ApiPropertyOptional({ enum: PAYMENT_STATUSES, example: 'REQUIRES_REVIEW' })
  @IsOptional()
  @IsIn(PAYMENT_STATUSES)
  status?: PaymentStatus;

  @ApiPropertyOptional({ enum: ['test', 'live'], example: 'live' })
  @IsOptional()
  @IsIn(['test', 'live'])
  mode?: 'test' | 'live';

  @ApiPropertyOptional({ example: 'order_10045' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  externalOrderId?: string;

  /** true: only payments with a refund stuck in PENDING, waiting for an admin to settle it. */
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  hasPendingRefund?: boolean;
}

export class AdminPaymentAttemptDto extends PaymentAttemptDto {
  @ApiProperty({ example: '8889e3ed-f843-4cd4-8ea1-db9a4d400922' })
  gatewayConnectionId: string;

  /** The order reference we sent to the gateway (Kashier: merchantOrderId). */
  @ApiProperty({ example: 'b8e2f4a6-1c3d-4e5f-8a9b-0c1d2e3f4a5b' })
  providerReference: string;

  @ApiPropertyOptional({
    example: '67adc07584f10c00121f6739',
    nullable: true,
    type: String,
  })
  providerSessionId: string | null;

  /** The gateway's own order id (Kashier: the order id used for refunds). */
  @ApiPropertyOptional({
    example: '93c799ea-ae6c-485c-bf36-a385acbb8c13',
    nullable: true,
    type: String,
  })
  providerOrderId: string | null;

  @ApiPropertyOptional({
    example: 'TX-69827599',
    nullable: true,
    type: String,
  })
  providerTransactionId: string | null;
}

export class AdminPaymentRefundDto extends PaymentRefundDto {
  /** The gateway's id for this refund. */
  @ApiPropertyOptional({
    example: 'TX-69827600',
    nullable: true,
    type: String,
  })
  providerRefundId: string | null;

  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  failureCode: string | null;
}

export class AdminPaymentDto extends OmitType(PaymentDto, [
  'attempts',
  'refunds',
] as const) {
  @ApiProperty({ example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e' })
  clientAppId: string;

  @ApiProperty({ type: [AdminPaymentAttemptDto] })
  attempts: AdminPaymentAttemptDto[];

  @ApiProperty({ type: [AdminPaymentRefundDto] })
  refunds: AdminPaymentRefundDto[];
}

export class AdminPaymentListDto {
  @ApiProperty({ type: [AdminPaymentDto] })
  items: AdminPaymentDto[];

  @ApiProperty({ example: 1 })
  total: number;

  @ApiProperty({ example: 50 })
  limit: number;

  @ApiProperty({ example: 0 })
  offset: number;
}

export class ResolveReviewDto {
  /**
   * SUCCEEDED: the payment is fine. CANCELLED: no money stays with the merchant.
   * REFUNDED: the money was already refunded at the gateway (no gateway call is made).
   */
  @ApiProperty({ enum: REVIEW_TARGETS, example: 'SUCCEEDED' })
  @IsIn(REVIEW_TARGETS)
  target: (typeof REVIEW_TARGETS)[number];

  /** Why. Required, kept in the audit log and sent to the client app. */
  @ApiProperty({
    example: 'Amount matches the Kashier dashboard; the first check was early',
    minLength: 3,
    maxLength: 500,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note: string;

  /** Required for REFUNDED: the refund's id at the gateway (from its dashboard). */
  @ApiPropertyOptional({ example: 'TX-69827600', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  gatewayRefundReference?: string;
}

export class ResolvePendingRefundDto {
  /** What the gateway dashboard shows for this refund. */
  @ApiProperty({ enum: REFUND_OUTCOMES, example: 'SUCCEEDED' })
  @IsIn(REFUND_OUTCOMES)
  outcome: (typeof REFUND_OUTCOMES)[number];

  /** Why. Required, kept in the audit log. */
  @ApiProperty({
    example: 'Refund TX-69827600 shows as successful in the Kashier dashboard',
    minLength: 3,
    maxLength: 500,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note: string;

  /** The refund's id at the gateway. Required for SUCCEEDED unless the gateway already gave one. */
  @ApiPropertyOptional({ example: 'TX-69827600', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  gatewayRefundReference?: string;
}
