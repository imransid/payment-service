import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../shared/interface/dto/pagination.dto.js';

export class ListAuditLogsQueryDto extends PaginationQueryDto {
  /** Only entries about this kind of thing. */
  @ApiPropertyOptional({
    example: 'client_app',
    enum: [
      'client_app',
      'api_key',
      'return_origin',
      'gateway_connection',
      'webhook_endpoint',
      'payment',
      'refund',
      'webhook_event',
    ],
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  entityType?: string;

  /** Only entries about this id. */
  @ApiPropertyOptional({ example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  entityId?: string;
}

export class AuditLogEntryDto {
  @ApiProperty({ example: '6a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d' })
  id: string;

  /** "admin", or "admin:<name>" when x-admin-actor was sent. */
  @ApiProperty({ example: 'admin:rafa' })
  actor: string;

  /** What happened. */
  @ApiProperty({ example: 'client_app.created' })
  action: string;

  @ApiProperty({ example: 'client_app' })
  entityType: string;

  @ApiPropertyOptional({ example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e' })
  entityId?: string;

  /** State before the change. Secrets are masked. */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { name: 'Go Style' },
  })
  before?: unknown;

  /** State after the change. Secrets are masked. */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { name: 'Go Style Egypt' },
  })
  after?: unknown;

  @ApiPropertyOptional({ example: '3f2c9a4e-8d1b-4c6f-9e2a-5b7d0c1e4f6a' })
  correlationId?: string;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;
}

export class AuditLogListDto {
  @ApiProperty({ type: [AuditLogEntryDto] })
  items: AuditLogEntryDto[];

  @ApiProperty({ example: 1 })
  total: number;

  @ApiProperty({ example: 50 })
  limit: number;

  @ApiProperty({ example: 0 })
  offset: number;
}
