import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PAYMENT_STATUSES } from '../domain/payment-status.js';

const LANGUAGES = ['en', 'ar'] as const;
const ATTEMPT_STATUSES = [
  'PENDING',
  'SUCCEEDED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
] as const;
const REFUND_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED'] as const;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export class CustomerDto {
  /** Where the gateway may send the receipt. */
  @ApiProperty({ example: 'customer@example.com', maxLength: 200 })
  @IsEmail()
  @MaxLength(200)
  email: string;

  /** Your own id for the customer. */
  @ApiProperty({ example: 'cust_8842', maxLength: 100 })
  @IsString()
  @Length(1, 100)
  reference: string;

  @ApiPropertyOptional({ example: 'Mona Ali', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ example: '+201000000000', maxLength: 30 })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;
}

export class PayeeDto {
  /** Your own id for the seller, for example a Go Style salon or branch. */
  @ApiProperty({ example: 'salon_17', maxLength: 100 })
  @IsString()
  @Length(1, 100)
  reference: string;

  /** The seller's account at the gateway. Kashier: the connected account merchant id (MID-...). */
  @ApiPropertyOptional({ example: 'MID-452-644', maxLength: 100 })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  providerAccountRef?: string;
}

export class CreatePaymentDto {
  /** Your own order id. One payment per order: a second create with the same id gets 409. */
  @ApiProperty({ example: 'order_10045', maxLength: 100 })
  @IsString()
  @Length(1, 100)
  @Matches(/^[A-Za-z0-9._:-]+$/, {
    message:
      'externalOrderId may contain letters, digits, ".", "_", ":" and "-"',
  })
  externalOrderId: string;

  /** Amount in minor units, 10000 = 100.00 EGP. A whole number, more than zero. */
  @ApiProperty({ example: 10000, minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(1_000_000_000_000)
  amount: number;

  /** ISO 4217 currency code. */
  @ApiProperty({ example: 'EGP', enum: ['EGP', 'USD', 'GBP', 'EUR'] })
  @Matches(/^[A-Z]{3}$/, {
    message: 'currency must be a 3 letter ISO 4217 code',
  })
  currency: string;

  @ApiProperty({ type: CustomerDto })
  @ValidateNested()
  @Type(() => CustomerDto)
  customer: CustomerDto;

  /** Shown to the customer on the checkout page where the gateway supports it. */
  @ApiPropertyOptional({ example: 'Haircut and blow dry', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  description?: string;

  /** Your own data, returned as is. Not sent to the gateway. */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { bookingId: 'bk_5521' },
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  /** Where the customer lands after checkout. Its origin must be on the app's allowlist. */
  @ApiProperty({
    example: 'https://gostyle.example.com/orders/10045/paid',
    maxLength: 2000,
  })
  @IsString()
  @MaxLength(2000)
  returnUrl: string;

  /**
   * Use this provider only (a name from GET /v1/admin/providers). Without it the app's
   * routing rules (priority, fallback) decide.
   */
  @ApiPropertyOptional({ example: 'kashier' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  provider?: string;

  /** Checkout page language. */
  @ApiPropertyOptional({ example: 'en', enum: LANGUAGES, default: 'en' })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: 'en' | 'ar';

  /** Marketplace: the seller this payment is for. Leave out if you are not a marketplace. */
  @ApiPropertyOptional({ type: PayeeDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PayeeDto)
  payee?: PayeeDto;
}

export class RetryPaymentDto {
  /** Switch to this provider for the new checkout (a name from GET /v1/admin/providers). */
  @ApiPropertyOptional({ example: 'kashier' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  provider?: string;
}

export class FindPaymentQueryDto {
  /** Your own order id. */
  @ApiProperty({ example: 'order_10045' })
  @IsString()
  @Length(1, 100)
  externalOrderId: string;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export class PaymentCustomerDto {
  @ApiProperty({ example: 'customer@example.com' })
  email: string;

  @ApiProperty({ example: 'cust_8842' })
  reference: string;

  @ApiPropertyOptional({ example: 'Mona Ali', nullable: true, type: String })
  name: string | null;

  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  phone: string | null;
}

export class PaymentPayeeDto {
  @ApiProperty({ example: 'salon_17' })
  reference: string;

  @ApiPropertyOptional({ example: 'MID-452-644', nullable: true, type: String })
  providerAccountRef: string | null;
}

export class PaymentAttemptDto {
  @ApiProperty({ example: 'b8e2f4a6-1c3d-4e5f-8a9b-0c1d2e3f4a5b' })
  id: string;

  @ApiProperty({ example: 'kashier' })
  provider: string;

  @ApiProperty({ example: 'PENDING', enum: ATTEMPT_STATUSES })
  status: (typeof ATTEMPT_STATUSES)[number];

  @ApiPropertyOptional({
    example:
      'https://payments.kashier.io/session/67adc07584f10c00121f6739?mode=test',
    nullable: true,
    type: String,
  })
  checkoutUrl: string | null;

  @ApiProperty({ example: '2026-10-28T11:00:00.000Z' })
  expiresAt: Date;

  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  failureCode: string | null;

  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  failureMessage: string | null;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;
}

export class PaymentRefundDto {
  @ApiProperty({ example: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f' })
  id: string;

  /** Minor units. */
  @ApiProperty({ example: 2500 })
  amount: number;

  @ApiProperty({ example: 'EGP' })
  currency: string;

  @ApiProperty({ example: 'SUCCEEDED', enum: REFUND_STATUSES })
  status: (typeof REFUND_STATUSES)[number];

  @ApiPropertyOptional({
    example: 'Customer asked',
    nullable: true,
    type: String,
  })
  reason: string | null;

  /** True when an admin recorded a refund made outside the service. */
  @ApiProperty({ example: false })
  isExternal: boolean;

  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  failureMessage: string | null;

  @ApiProperty({ example: '2026-10-28T10:30:00.000Z' })
  createdAt: Date;
}

export class PaymentDto {
  @ApiProperty({ example: '5d1c9a7e-2b4f-4c6a-8e0d-1f3b5a7c9e2d' })
  id: string;

  @ApiProperty({ example: 'order_10045' })
  externalOrderId: string;

  @ApiProperty({ example: 'PENDING', enum: PAYMENT_STATUSES })
  status: (typeof PAYMENT_STATUSES)[number];

  /** Minor units, 10000 = 100.00 EGP. */
  @ApiProperty({ example: 10000 })
  amount: number;

  @ApiProperty({ example: 'EGP' })
  currency: string;

  @ApiProperty({ example: 'test', enum: ['test', 'live'] })
  mode: 'test' | 'live';

  /** Where to send the customer now (the open checkout), if any. */
  @ApiPropertyOptional({
    example:
      'https://payments.kashier.io/session/67adc07584f10c00121f6739?mode=test',
    nullable: true,
    type: String,
  })
  checkoutUrl: string | null;

  /** When the open checkout stops working. */
  @ApiPropertyOptional({
    example: '2026-10-28T11:00:00.000Z',
    nullable: true,
    type: Date,
  })
  expiresAt: Date | null;

  @ApiPropertyOptional({
    example: 'Haircut and blow dry',
    nullable: true,
    type: String,
  })
  description: string | null;

  @ApiProperty({ type: PaymentCustomerDto })
  customer: PaymentCustomerDto;

  @ApiPropertyOptional({ type: PaymentPayeeDto, nullable: true })
  payee: PaymentPayeeDto | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { bookingId: 'bk_5521' },
  })
  metadata: Record<string, unknown> | null;

  @ApiProperty({ example: 'https://gostyle.example.com/orders/10045/paid' })
  returnUrl: string;

  @ApiProperty({ example: 'en', enum: LANGUAGES })
  language: 'en' | 'ar';

  /** Minor units refunded so far. */
  @ApiProperty({ example: 0 })
  refundedAmount: number;

  /** Minor units that can still be refunded. */
  @ApiProperty({ example: 0 })
  refundableAmount: number;

  /** Why the payment needs review (only for REQUIRES_REVIEW, or after one). */
  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  reviewReason: string | null;

  /**
   * Why a PENDING payment is still pending. ON_HOLD: the gateway authorised it but holds it for
   * manual review in its dashboard. It ends as SUCCEEDED or FAILED once the merchant decides.
   */
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    enum: ['ON_HOLD'],
    type: String,
  })
  pendingReason: 'ON_HOLD' | null;

  @ApiProperty({ type: [PaymentAttemptDto] })
  attempts: PaymentAttemptDto[];

  @ApiProperty({ type: [PaymentRefundDto] })
  refunds: PaymentRefundDto[];

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  updatedAt: Date;
}

export class CreatePaymentResponseDto {
  @ApiProperty({ example: '5d1c9a7e-2b4f-4c6a-8e0d-1f3b5a7c9e2d' })
  paymentId: string;

  @ApiProperty({ example: 'PENDING', enum: PAYMENT_STATUSES })
  status: (typeof PAYMENT_STATUSES)[number];

  /** Send the customer here. */
  @ApiPropertyOptional({
    example:
      'https://payments.kashier.io/session/67adc07584f10c00121f6739?mode=test',
    nullable: true,
    type: String,
  })
  checkoutUrl: string | null;

  @ApiPropertyOptional({
    example: '2026-10-28T11:00:00.000Z',
    nullable: true,
    type: Date,
  })
  expiresAt: Date | null;

  /** The full payment. */
  @ApiProperty({ type: PaymentDto })
  payment: PaymentDto;
}
