import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ErrorDetailDto {
  /** The input field the problem is about, as a dotted path. Missing when it is not about one field. */
  @ApiPropertyOptional({ example: 'customer.email' })
  field?: string;

  /** What is wrong, in plain English. */
  @ApiProperty({ example: 'customer.email must be an email' })
  message: string;
}

export class ErrorBodyDto {
  /** Stable, machine-readable code. Safe to branch on. */
  @ApiProperty({ example: 'VALIDATION_FAILED' })
  code: string;

  /** Human-readable summary. May change wording, so do not branch on it. */
  @ApiProperty({ example: 'Request validation failed' })
  message: string;

  /** Extra information, for example one entry per invalid field. */
  details?: ErrorDetailDto[];
}

/** The shape of every error response from this service. */
export class ErrorResponseDto {
  error: ErrorBodyDto;

  /** Same value as the x-correlation-id response header. Quote it when reporting a problem. */
  @ApiProperty({ example: '3f2c9a4e-8d1b-4c6f-9e2a-5b7d0c1e4f6a' })
  correlationId: string;
}
