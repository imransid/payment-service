import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

const MODES = ['test', 'live'] as const;
const CREDENTIALS_EXAMPLE = {
  secretKey: '<kashier secret key>',
  apiKey: '<kashier payment api key>',
  merchantId: 'MID-12345-678',
};

export class CreateGatewayConnectionDto {
  /** Adapter name. See GET /v1/admin/providers for the list. */
  @ApiProperty({ example: 'kashier' })
  @IsString()
  @MaxLength(40)
  provider: string;

  /** test connections are used by test API keys only, live by live keys only. */
  @ApiProperty({ example: 'test', enum: MODES })
  @IsIn(MODES)
  mode: 'test' | 'live';

  /** A note, for example which merchant account this is. */
  @ApiPropertyOptional({ example: 'Kashier test account', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;

  /** Provider-specific secrets. Encrypted at rest and never returned by any endpoint. */
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: CREDENTIALS_EXAMPLE,
  })
  @IsObject()
  credentials: Record<string, unknown>;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isEnabled: boolean = true;

  /** Lower number is tried first. */
  @ApiPropertyOptional({
    example: 10,
    default: 100,
    minimum: 1,
    maximum: 10000,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  priority: number = 100;

  /** May be tried when a higher priority connection fails to create a checkout. */
  @ApiPropertyOptional({ example: false, default: false })
  @IsOptional()
  @IsBoolean()
  isFallback: boolean = false;

  /** ISO 4217 codes. Default: everything the provider supports. */
  @ApiPropertyOptional({ example: ['EGP', 'USD'], type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(/^[A-Z]{3}$/, {
    each: true,
    message: 'each currency must be a 3 letter code',
  })
  supportedCurrencies?: string[];

  /** Allow marketplace payments with a payee providerAccountRef (Kashier connected accounts). */
  @ApiPropertyOptional({ example: false, default: false })
  @IsOptional()
  @IsBoolean()
  supportsConnectedAccounts: boolean = false;
}

export class UpdateGatewayConnectionDto {
  @ApiPropertyOptional({
    example: 'Kashier test account',
    maxLength: 100,
    nullable: true,
    type: String,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  label?: string | null;

  /** false stops new payments using this connection at once. */
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  /** Lower number is tried first. Change it to switch an app to another gateway. */
  @ApiPropertyOptional({ example: 5, minimum: 1, maximum: 10000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  priority?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isFallback?: boolean;

  @ApiPropertyOptional({ example: ['EGP'], type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(/^[A-Z]{3}$/, {
    each: true,
    message: 'each currency must be a 3 letter code',
  })
  supportedCurrencies?: string[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  supportsConnectedAccounts?: boolean;

  /** Replaces all credentials at once. */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: CREDENTIALS_EXAMPLE,
  })
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
}

export class GatewayConnectionDto {
  @ApiProperty({ example: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d' })
  id: string;

  @ApiProperty({ example: '0b7f5c0e-2c41-4a3f-9c55-6c3b7b0a1d2e' })
  clientAppId: string;

  @ApiProperty({ example: 'kashier' })
  provider: string;

  @ApiProperty({ example: 'test', enum: MODES })
  mode: 'test' | 'live';

  @ApiPropertyOptional({
    example: 'Kashier test account',
    nullable: true,
    type: String,
  })
  label: string | null;

  @ApiProperty({ example: true })
  isEnabled: boolean;

  @ApiProperty({ example: 10 })
  priority: number;

  @ApiProperty({ example: false })
  isFallback: boolean;

  @ApiProperty({ example: ['EGP', 'USD'], type: [String] })
  supportedCurrencies: string[];

  @ApiProperty({ example: false })
  supportsConnectedAccounts: boolean;

  /** Always true. The credentials themselves are never returned. */
  @ApiProperty({ example: true })
  credentialsConfigured: boolean;

  /**
   * Where this gateway posts webhooks. Gateways that get it per payment (Kashier) need nothing
   * more; for gateways with one URL per merchant account, enter it in their dashboard.
   */
  @ApiProperty({
    example:
      'https://payments.example.com/v1/webhooks/kashier/9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
  })
  webhookUrl: string;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  updatedAt: Date;
}

export class GatewayConnectionListDto {
  @ApiProperty({ type: [GatewayConnectionDto] })
  items: GatewayConnectionDto[];
}

export class PaymentProviderDto {
  @ApiProperty({ example: 'kashier' })
  name: string;

  @ApiProperty({ example: true })
  refunds: boolean;

  @ApiProperty({ example: true })
  partialRefunds: boolean;

  @ApiProperty({ example: true })
  connectedAccounts: boolean;

  @ApiProperty({ example: ['EGP', 'USD', 'GBP', 'EUR'], type: [String] })
  currencies: string[];

  @ApiProperty({ example: ['card', 'wallet'], type: [String] })
  methods: string[];

  /** Fields to put in "credentials" when adding a connection. */
  @ApiProperty({
    example: ['secretKey', 'apiKey', 'merchantId'],
    type: [String],
  })
  credentialFields: string[];

  /** false: switched off with the kill switch. New payments skip it; old ones keep using it. */
  @ApiProperty({ example: true })
  isEnabled: boolean;

  /** Why it was switched off. */
  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  disabledReason: string | null;
}

export class PaymentProviderListDto {
  @ApiProperty({ type: [PaymentProviderDto] })
  items: PaymentProviderDto[];
}

export class SetProviderStatusDto {
  /** false switches the provider off for new payments of every client app. */
  @ApiProperty({ example: false })
  @IsBoolean()
  enabled: boolean;

  /** Why, shown to admins. Kept only while the provider is switched off. */
  @ApiPropertyOptional({ example: 'Telr outage', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class ProviderStatusDto {
  @ApiProperty({ example: 'telr' })
  provider: string;

  @ApiProperty({ example: false })
  isEnabled: boolean;

  @ApiPropertyOptional({
    example: 'Telr outage',
    nullable: true,
    type: String,
  })
  reason: string | null;

  @ApiProperty({ example: '2026-11-18T10:00:00.000Z' })
  updatedAt: Date;
}

export class RoutingQueryDto {
  @ApiProperty({ example: 'live', enum: MODES })
  @IsIn(MODES)
  mode: 'test' | 'live';

  @ApiProperty({ example: 'EGP' })
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a 3 letter code' })
  currency: string;
}

export class RoutingErrorDto {
  @ApiProperty({ example: 'NO_GATEWAY_AVAILABLE' })
  code: string;

  @ApiProperty({
    example: 'No enabled live gateway connection supports EGP',
  })
  message: string;
}

export class RoutingPreviewDto {
  @ApiProperty({ example: 'live', enum: MODES })
  mode: 'test' | 'live';

  @ApiProperty({ example: 'EGP' })
  currency: string;

  /** What a new payment would try now, in order: primary first, then fallbacks. */
  @ApiProperty({ type: [GatewayConnectionDto] })
  connections: GatewayConnectionDto[];

  /** Why no connection fits, or null. */
  @ApiPropertyOptional({ type: RoutingErrorDto, nullable: true })
  error: RoutingErrorDto | null;
}
