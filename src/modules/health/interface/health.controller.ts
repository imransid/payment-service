import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { APP_VERSION } from '../../../config/app-info.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { HealthResponseDto } from './health-response.dto.js';

// VERSION_NEUTRAL keeps this at /health (no /v1): infrastructure probes should not change with API versions.
@ApiTags(ApiTag.Health)
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  @Get()
  @ApiOperation({
    operationId: 'getHealth',
    summary: 'Check that the service is up',
    description:
      'Returns ok when the service can answer requests. Used by Docker and load balancers. No API key needed.',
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
}
