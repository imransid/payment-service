import { ApiProperty } from '@nestjs/swagger';

export class HealthResponseDto {
  /** Always "ok" when the service can answer requests. */
  @ApiProperty({ example: 'ok', enum: ['ok'] })
  status: 'ok';

  /** Service version, from package.json. */
  @ApiProperty({ example: '0.1.0' })
  version: string;

  /** Seconds since the process started. */
  @ApiProperty({ example: 3600 })
  uptimeSeconds: number;
}
