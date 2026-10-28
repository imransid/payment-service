import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PaginationQueryDto } from '../../../shared/interface/dto/pagination.dto.js';
import {
  OUTBOX_STATUSES,
  type OutboxStatus,
} from '../application/outbox.repository.js';

const EXAMPLE_EVENT_ID = '5d0c7c51-1b7e-4b8e-9a43-2f0f3b1f6a10';
const EXAMPLE_CLIENT_APP_ID = '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e';
const EXAMPLE_PAYMENT_ID = '9a4e2b1c-7d3f-4e8a-b6c5-1f2e3d4c5b6a';

export class ListWebhookEventsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: EXAMPLE_CLIENT_APP_ID, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  clientAppId?: string;

  /** PENDING (waiting or retrying), DELIVERED, FAILED (gave up) or SKIPPED (no webhook URL). */
  @ApiPropertyOptional({ enum: OUTBOX_STATUSES, example: 'FAILED' })
  @IsOptional()
  @IsIn(OUTBOX_STATUSES)
  status?: OutboxStatus;

  /** Only events about this payment. */
  @ApiPropertyOptional({ example: EXAMPLE_PAYMENT_ID, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  paymentId?: string;

  /** Only events of this type. */
  @ApiPropertyOptional({ example: 'payment.succeeded' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  type?: string;
}

export class ListWebhookDeliveriesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: EXAMPLE_CLIENT_APP_ID, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  clientAppId?: string;

  /** Only deliveries of this event. */
  @ApiPropertyOptional({ example: EXAMPLE_EVENT_ID, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  eventId?: string;

  /** true: only successful deliveries, false: only failed ones. */
  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  succeeded?: boolean;
}

export class WebhookEventDto {
  /** Also sent as x-payment-event-id and as "id" in the body. Same on every retry. */
  @ApiProperty({ example: EXAMPLE_EVENT_ID })
  id: string;

  @ApiProperty({ example: EXAMPLE_CLIENT_APP_ID })
  clientAppId: string;

  @ApiProperty({ example: 'payment.succeeded' })
  type: string;

  /** The payment this event is about. */
  @ApiProperty({ example: EXAMPLE_PAYMENT_ID })
  paymentId: string;

  @ApiProperty({ enum: OUTBOX_STATUSES, example: 'DELIVERED' })
  status: OutboxStatus;

  /** Automatic tries so far. Manual resends are not counted. */
  @ApiProperty({ example: 1 })
  attempts: number;

  /** When the next automatic try happens (only meaningful while PENDING). */
  @ApiProperty({ example: '2026-10-28T10:00:30.000Z' })
  nextAttemptAt: Date;

  @ApiPropertyOptional({
    example: 'HTTP 500',
    nullable: true,
    type: String,
  })
  lastError: string | null;

  @ApiPropertyOptional({
    example: '2026-10-28T10:00:01.000Z',
    nullable: true,
    type: Date,
  })
  deliveredAt: Date | null;

  /** The "data" object the client app receives. */
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: {
      paymentId: EXAMPLE_PAYMENT_ID,
      externalOrderId: 'order_10045',
      status: 'SUCCEEDED',
      amountMinor: 10000,
      currency: 'EGP',
      mode: 'test',
    },
  })
  data: Record<string, unknown>;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;
}

export class WebhookDeliveryDto {
  @ApiProperty({ example: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f' })
  id: string;

  @ApiProperty({ example: EXAMPLE_EVENT_ID })
  eventId: string;

  @ApiProperty({ example: EXAMPLE_CLIENT_APP_ID })
  clientAppId: string;

  @ApiProperty({ example: 'https://gostyle.example.com/hooks/payments' })
  url: string;

  /** 1 for the first delivery of the event, then 2, 3 ... (manual resends included). */
  @ApiProperty({ example: 1 })
  attemptNumber: number;

  @ApiProperty({ example: false })
  isManualResend: boolean;

  /** True only for a 2xx answer. */
  @ApiProperty({ example: true })
  succeeded: boolean;

  @ApiPropertyOptional({ example: 200, nullable: true, type: Number })
  responseStatus: number | null;

  /** The first 1000 characters of the client app's answer. */
  @ApiPropertyOptional({ example: 'ok', nullable: true, type: String })
  responseBody: string | null;

  @ApiPropertyOptional({
    example: 'No answer from gostyle.example.com in time',
    nullable: true,
    type: String,
  })
  error: string | null;

  @ApiProperty({ example: 142 })
  durationMs: number;

  @ApiProperty({ example: '2026-10-28T10:00:01.000Z' })
  createdAt: Date;
}

export class WebhookEventDetailDto extends WebhookEventDto {
  /** Every delivery of this event, oldest first. */
  @ApiProperty({ type: [WebhookDeliveryDto] })
  deliveries: WebhookDeliveryDto[];
}

export class WebhookEventListDto {
  @ApiProperty({ type: [WebhookEventDto] })
  items: WebhookEventDto[];

  @ApiProperty({ example: 1 })
  total: number;

  @ApiProperty({ example: 50 })
  limit: number;

  @ApiProperty({ example: 0 })
  offset: number;
}

export class WebhookDeliveryListDto {
  @ApiProperty({ type: [WebhookDeliveryDto] })
  items: WebhookDeliveryDto[];

  @ApiProperty({ example: 1 })
  total: number;

  @ApiProperty({ example: 50 })
  limit: number;

  @ApiProperty({ example: 0 })
  offset: number;
}

export class ResendWebhookResultDto {
  /** The event after the resend: DELIVERED if it worked, otherwise unchanged. */
  @ApiProperty({ type: WebhookEventDto })
  event: WebhookEventDto;

  /** The delivery that was just made. Check succeeded and responseStatus. */
  @ApiProperty({ type: WebhookDeliveryDto })
  delivery: WebhookDeliveryDto;
}
