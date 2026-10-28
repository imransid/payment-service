import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuditContext } from '../../../shared/application/audit-context.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import {
  AdminAuth,
  CurrentAdmin,
} from '../../../shared/interface/auth/admin-auth.decorator.js';
import { PaginationQueryDto } from '../../../shared/interface/dto/pagination.dto.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { AddReturnOriginUseCase } from '../application/use-cases/add-return-origin.use-case.js';
import { CreateClientAppUseCase } from '../application/use-cases/create-client-app.use-case.js';
import { DeleteClientAppUseCase } from '../application/use-cases/delete-client-app.use-case.js';
import { GetClientAppUseCase } from '../application/use-cases/get-client-app.use-case.js';
import { IssueApiKeyUseCase } from '../application/use-cases/issue-api-key.use-case.js';
import { ListClientAppsUseCase } from '../application/use-cases/list-client-apps.use-case.js';
import { RemoveReturnOriginUseCase } from '../application/use-cases/remove-return-origin.use-case.js';
import { RevokeApiKeyUseCase } from '../application/use-cases/revoke-api-key.use-case.js';
import { RotateApiKeyUseCase } from '../application/use-cases/rotate-api-key.use-case.js';
import { UpdateClientAppUseCase } from '../application/use-cases/update-client-app.use-case.js';
import {
  AddReturnOriginDto,
  ApiKeyDto,
  ClientAppDto,
  ClientAppListDto,
  CreateClientAppDto,
  CreateClientAppResponseDto,
  IssueApiKeyDto,
  IssuedApiKeyDto,
  ReturnOriginDto,
  RotateApiKeyDto,
  RotateApiKeyResponseDto,
  UpdateClientAppDto,
} from './client-app.dto.js';
import {
  toApiKeyDto,
  toClientAppDto,
  toClientAppSummaryDto,
  toIssuedApiKeyDto,
} from './client-app.mapper.js';

const clientAppIdPipe = new ParseUUIDPipe();

@ApiTags(ApiTag.AdminClientApps)
@AdminAuth()
@Controller({ path: 'admin/client-apps', version: '1' })
export class AdminClientAppsController {
  constructor(
    private readonly createClientApp: CreateClientAppUseCase,
    private readonly listClientApps: ListClientAppsUseCase,
    private readonly getClientApp: GetClientAppUseCase,
    private readonly updateClientApp: UpdateClientAppUseCase,
    private readonly deleteClientApp: DeleteClientAppUseCase,
    private readonly issueApiKey: IssueApiKeyUseCase,
    private readonly rotateApiKey: RotateApiKeyUseCase,
    private readonly revokeApiKey: RevokeApiKeyUseCase,
    private readonly addReturnOrigin: AddReturnOriginUseCase,
    private readonly removeReturnOrigin: RemoveReturnOriginUseCase,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post()
  @ApiOperation({
    operationId: 'createClientApp',
    summary: 'Register a client app',
    description:
      'Creates a client app and its first API key. The full key is in this response only: store it now. Optionally lists the return origins (sites customers may be sent back to).',
  })
  @ApiBody({
    type: CreateClientAppDto,
    examples: {
      'Go Style, test key': {
        value: {
          name: 'Go Style',
          initialApiKeyMode: 'test',
          returnOrigins: ['https://gostyle.example.com'],
        },
      },
      Minimal: { value: { name: 'Pick&Go' } },
    },
  })
  @ApiCreatedResponse({
    type: CreateClientAppResponseDto,
    description: 'Created. apiKey.key is shown only this once.',
  })
  @ApiStandardErrors(400, 401, 422)
  async create(
    @Body() body: CreateClientAppDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<CreateClientAppResponseDto> {
    const result = await this.createClientApp.execute(body, admin);
    const now = this.clock.now();
    return {
      clientApp: toClientAppDto(result.clientApp, now),
      apiKey: toIssuedApiKeyDto(result.apiKey, now),
    };
  }

  @Get()
  @ApiOperation({
    operationId: 'listClientApps',
    summary: 'List client apps',
    description: 'Newest first. Use limit and offset to page.',
  })
  @ApiOkResponse({
    type: ClientAppListDto,
    description: 'A page of client apps.',
  })
  @ApiStandardErrors(400, 401)
  async list(@Query() query: PaginationQueryDto): Promise<ClientAppListDto> {
    const { items, total } = await this.listClientApps.execute(query);
    return {
      items: items.map(toClientAppSummaryDto),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  @Get(':clientAppId')
  @ApiOperation({
    operationId: 'getClientApp',
    summary: 'Get a client app',
    description:
      'The app with its API keys (prefix and status only, never the key) and its return origins.',
  })
  @ApiOkResponse({ type: ClientAppDto, description: 'The client app.' })
  @ApiStandardErrors(400, 401, 404)
  async get(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
  ): Promise<ClientAppDto> {
    return toClientAppDto(
      await this.getClientApp.execute(clientAppId),
      this.clock.now(),
    );
  }

  @Patch(':clientAppId')
  @ApiOperation({
    operationId: 'updateClientApp',
    summary: 'Rename, disable or enable a client app',
    description:
      "Disabling (isActive=false) makes all of the app's API keys stop working at once, without deleting anything.",
  })
  @ApiOkResponse({ type: ClientAppDto, description: 'The updated client app.' })
  @ApiStandardErrors(400, 401, 404)
  async update(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @Body() body: UpdateClientAppDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<ClientAppDto> {
    return toClientAppDto(
      await this.updateClientApp.execute(clientAppId, body, admin),
      this.clock.now(),
    );
  }

  @Delete(':clientAppId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'deleteClientApp',
    summary: 'Delete a client app that never took a payment',
    description:
      'Deletes the app with its keys, origins and gateway connections. Refused (409) once the app has payments, because payments are financial records: disable the app instead.',
  })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiStandardErrors(400, 401, 404, 409)
  async delete(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<void> {
    await this.deleteClientApp.execute(clientAppId, admin);
  }

  @Post(':clientAppId/api-keys')
  @ApiOperation({
    operationId: 'issueApiKey',
    summary: 'Issue an extra API key',
    description:
      'At most 2 usable keys per mode. The full key is in this response only.',
  })
  @ApiCreatedResponse({
    type: IssuedApiKeyDto,
    description: 'Issued. key is shown only this once.',
  })
  @ApiStandardErrors(400, 401, 404, 409)
  async issue(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @Body() body: IssueApiKeyDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<IssuedApiKeyDto> {
    return toIssuedApiKeyDto(
      await this.issueApiKey.execute(clientAppId, body, admin),
      this.clock.now(),
    );
  }

  @Post(':clientAppId/api-keys/:apiKeyId/rotate')
  @ApiOperation({
    operationId: 'rotateApiKey',
    summary: 'Rotate an API key without downtime',
    description:
      'Issues a new key and keeps the old one working for graceHours (default 24), so the client app can switch over. Both keys work during that time.',
  })
  @ApiBody({
    type: RotateApiKeyDto,
    examples: {
      'Default 24 hour grace': { value: {} },
      'Old key stops at once': { value: { graceHours: 0 } },
    },
  })
  @ApiCreatedResponse({
    type: RotateApiKeyResponseDto,
    description: 'Rotated. newApiKey.key is shown only this once.',
  })
  @ApiStandardErrors(400, 401, 404, 409)
  async rotate(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @Param('apiKeyId', new ParseUUIDPipe()) apiKeyId: string,
    @Body() body: RotateApiKeyDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<RotateApiKeyResponseDto> {
    const result = await this.rotateApiKey.execute(
      clientAppId,
      apiKeyId,
      body,
      admin,
    );
    const now = this.clock.now();
    return {
      newApiKey: toIssuedApiKeyDto(result.newApiKey, now),
      previousApiKey: toApiKeyDto(result.previousApiKey, now),
    };
  }

  @Post(':clientAppId/api-keys/:apiKeyId/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'revokeApiKey',
    summary: 'Revoke an API key',
    description:
      'The key stops working immediately and cannot be switched back on.',
  })
  @ApiOkResponse({ type: ApiKeyDto, description: 'The revoked key.' })
  @ApiStandardErrors(400, 401, 404, 409)
  async revoke(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @Param('apiKeyId', new ParseUUIDPipe()) apiKeyId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<ApiKeyDto> {
    return toApiKeyDto(
      await this.revokeApiKey.execute(clientAppId, apiKeyId, admin),
      this.clock.now(),
    );
  }

  @Post(':clientAppId/return-origins')
  @ApiOperation({
    operationId: 'addReturnOrigin',
    summary: 'Allow a return origin',
    description:
      "A payment's returnUrl must start with one of these origins. This prevents open redirects. https only (http allowed for localhost).",
  })
  @ApiCreatedResponse({ type: ReturnOriginDto, description: 'Added.' })
  @ApiStandardErrors(400, 401, 404, 409, 422)
  async addOrigin(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @Body() body: AddReturnOriginDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<ReturnOriginDto> {
    const record = await this.addReturnOrigin.execute(
      clientAppId,
      body.origin,
      admin,
    );
    return {
      id: record.id,
      origin: record.origin,
      createdAt: record.createdAt,
    };
  }

  @Delete(':clientAppId/return-origins/:originId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'removeReturnOrigin',
    summary: 'Remove a return origin',
    description: 'New payments can no longer return customers to this origin.',
  })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiStandardErrors(400, 401, 404)
  async removeOrigin(
    @Param('clientAppId', clientAppIdPipe) clientAppId: string,
    @Param('originId', new ParseUUIDPipe()) originId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<void> {
    await this.removeReturnOrigin.execute(clientAppId, originId, admin);
  }
}
