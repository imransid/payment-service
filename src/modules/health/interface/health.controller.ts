import { Controller, Get, HttpStatus, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { APP_VERSION } from '../../../config/app-info.js';
import { PrismaService } from '../../../shared/infrastructure/prisma/prisma.service.js';
import {
  ApiException,
  ErrorCode,
} from '../../../shared/interface/errors/api-error.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import {
  HealthResponseDto,
  ReadinessResponseDto,
} from './health-response.dto.js';

// VERSION_NEUTRAL keeps these at /health (no /v1): infrastructure probes should not change with API versions.
// Talks to PrismaService directly: a health probe has no business logic worth a use case.
@ApiTags(ApiTag.Health)
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({
    operationId: 'getHealth',
    summary: 'Check that the service is up',
    description:
      'Liveness: returns ok when the process can answer requests, without touching the database. Used by the Docker healthcheck. No API key needed.',
  })
  @ApiOkResponse({ type: HealthResponseDto, description: 'The service is up.' })
  @ApiStandardErrors()
  getHealth(): HealthResponseDto {
    return {
      status: 'ok',
      version: APP_VERSION,
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  @Get('ready')
  @ApiOperation({
    operationId: 'getReadiness',
    summary: 'Check that the service can reach its database',
    description:
      'Readiness: returns ok only when the database answers. Load balancers should send traffic only when this is ok. Returns 503 when the database is down. No API key needed.',
  })
  @ApiOkResponse({
    type: ReadinessResponseDto,
    description: 'The service and its database are up.',
  })
  @ApiStandardErrors(503)
  async getReadiness(): Promise<ReadinessResponseDto> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.ServiceUnavailable,
        'The database is not reachable',
      );
    }
    return { status: 'ok', database: 'up' };
  }
}
