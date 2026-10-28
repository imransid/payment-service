import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedClientApp } from '../../../shared/application/authenticated-client-app.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { GetClientAppUseCase } from '../application/use-cases/get-client-app.use-case.js';
import { ClientAppAuth, CurrentClientApp } from './api-key.guard.js';
import { CurrentClientAppDto } from './client-app.dto.js';

@ApiTags(ApiTag.ClientApp)
@ClientAppAuth()
@Controller({ path: 'client-app', version: '1' })
export class ClientAppController {
  constructor(private readonly getClientApp: GetClientAppUseCase) {}

  @Get()
  @ApiOperation({
    operationId: 'getCurrentClientApp',
    summary: 'Who am I',
    description:
      'Returns the client app behind the x-api-key, the key mode and the allowed return origins. Handy to check a key works.',
  })
  @ApiOkResponse({
    type: CurrentClientAppDto,
    description: 'The client app of this key.',
  })
  @ApiStandardErrors(401)
  async me(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
  ): Promise<CurrentClientAppDto> {
    const app = await this.getClientApp.execute(clientApp.id);
    return {
      id: app.id,
      name: app.name,
      mode: clientApp.mode,
      returnOrigins: app.returnOrigins.map((origin) => origin.origin),
    };
  }
}
