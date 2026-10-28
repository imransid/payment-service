import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const MODES = ['test', 'live'] as const;
const KEY_STATUSES = ['active', 'expiring', 'expired', 'revoked'] as const;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export class CreateClientAppDto {
  /** Display name of the client app. */
  @ApiProperty({ example: 'Go Style', minLength: 1, maxLength: 100 })
  @IsString()
  @Length(1, 100)
  name: string;

  /** Mode of the first API key. A test key only ever uses test gateway connections. */
  @ApiPropertyOptional({ example: 'test', enum: MODES, default: 'test' })
  @IsOptional()
  @IsIn(MODES)
  initialApiKeyMode: 'test' | 'live' = 'test';

  /** Sites the customer may be sent back to after checkout (origin only, https). */
  @ApiPropertyOptional({
    example: ['https://gostyle.example.com'],
    type: [String],
    maxItems: 20,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  returnOrigins: string[] = [];
}

export class UpdateClientAppDto {
  /** New display name. */
  @ApiPropertyOptional({
    example: 'Go Style Egypt',
    minLength: 1,
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  /** false disables the app: all its API keys stop working at once. */
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class IssueApiKeyDto {
  /** test keys only use test gateway connections, live keys only live ones. */
  @ApiProperty({ example: 'test', enum: MODES })
  @IsIn(MODES)
  mode: 'test' | 'live';

  /** A note to recognise the key later, for example where it is deployed. */
  @ApiPropertyOptional({ example: 'staging server', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}

export class RotateApiKeyDto {
  /** How long the old key keeps working, in hours (0 to 168). */
  @ApiPropertyOptional({ example: 24, default: 24, minimum: 0, maximum: 168 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(168)
  graceHours: number = 24;
}

export class AddReturnOriginDto {
  /** Origin only: scheme, host and optional port. https, or http for localhost. */
  @ApiProperty({ example: 'https://gostyle.example.com', maxLength: 200 })
  @IsString()
  @MaxLength(200)
  origin: string;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export class ApiKeyDto {
  @ApiProperty({ example: '5f0c6a8e-1b2d-4c3e-9f4a-0b1c2d3e4f5a' })
  id: string;

  @ApiProperty({ example: 'test', enum: MODES })
  mode: 'test' | 'live';

  /** Public part of the key. Safe to show; the full key is never shown again. */
  @ApiProperty({ example: 'psk_test_k3j9x0m2p7qa' })
  prefix: string;

  @ApiPropertyOptional({ example: 'initial', nullable: true, type: String })
  label: string | null;

  /** active, expiring (being rotated out), expired or revoked. */
  @ApiProperty({ example: 'active', enum: KEY_STATUSES })
  status: (typeof KEY_STATUSES)[number];

  @ApiPropertyOptional({ example: null, nullable: true, type: Date })
  lastUsedAt: Date | null;

  /** When a rotated-out key stops working. */
  @ApiPropertyOptional({ example: null, nullable: true, type: Date })
  expiresAt: Date | null;

  @ApiPropertyOptional({ example: null, nullable: true, type: Date })
  revokedAt: Date | null;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;
}

export class IssuedApiKeyDto extends ApiKeyDto {
  /** The full key. Shown only in this response: store it now, it cannot be shown again. */
  @ApiProperty({
    example:
      'psk_test_k3j9x0m2p7qa_Q2hhbmdlTWVJbkdpdEhpc3RvcnlJc05vdEFTZWNyZXQ',
  })
  key: string;
}

export class ReturnOriginDto {
  @ApiProperty({ example: '7d3e2f1a-0b9c-4d8e-a7f6-5e4d3c2b1a09' })
  id: string;

  @ApiProperty({ example: 'https://gostyle.example.com' })
  origin: string;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;
}

export class ClientAppSummaryDto {
  @ApiProperty({ example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e' })
  id: string;

  @ApiProperty({ example: 'Go Style' })
  name: string;

  /** Disabled apps cannot use their API keys. */
  @ApiProperty({ example: true })
  isActive: boolean;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  updatedAt: Date;
}

export class ClientAppDto extends ClientAppSummaryDto {
  @ApiProperty({ type: [ApiKeyDto] })
  apiKeys: ApiKeyDto[];

  @ApiProperty({ type: [ReturnOriginDto] })
  returnOrigins: ReturnOriginDto[];
}

export class CreateClientAppResponseDto {
  @ApiProperty({ type: ClientAppDto })
  clientApp: ClientAppDto;

  /** The first API key, with the full key shown this once. */
  @ApiProperty({ type: IssuedApiKeyDto })
  apiKey: IssuedApiKeyDto;
}

export class ClientAppListDto {
  @ApiProperty({ type: [ClientAppSummaryDto] })
  items: ClientAppSummaryDto[];

  @ApiProperty({ example: 1 })
  total: number;

  @ApiProperty({ example: 50 })
  limit: number;

  @ApiProperty({ example: 0 })
  offset: number;
}

export class RotateApiKeyResponseDto {
  /** The new key, with the full key shown this once. */
  @ApiProperty({ type: IssuedApiKeyDto })
  newApiKey: IssuedApiKeyDto;

  /** The old key, now "expiring": it keeps working until expiresAt. */
  @ApiProperty({ type: ApiKeyDto })
  previousApiKey: ApiKeyDto;
}

export class CurrentClientAppDto {
  @ApiProperty({ example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e' })
  id: string;

  @ApiProperty({ example: 'Go Style' })
  name: string;

  /** Mode of the API key used for this request. */
  @ApiProperty({ example: 'test', enum: MODES })
  mode: 'test' | 'live';

  /** Origins a payment's returnUrl may point to. */
  @ApiProperty({ example: ['https://gostyle.example.com'], type: [String] })
  returnOrigins: string[];
}
