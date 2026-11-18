import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AppConfig } from '../../../config/app-config.js';
import type { AuditContext } from '../../../shared/application/audit-context.js';
import {
  AdminAuth,
  CurrentAdmin,
} from '../../../shared/interface/auth/admin-auth.decorator.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import type { GatewayConnectionRecord } from '../application/gateway-connection.repository.js';
import { ProviderRegistry } from '../application/provider-registry.js';
import { providerWebhookUrl } from '../application/webhook-url.js';
import { CreateGatewayConnectionUseCase } from '../application/use-cases/create-gateway-connection.use-case.js';
import { DeleteGatewayConnectionUseCase } from '../application/use-cases/delete-gateway-connection.use-case.js';
import { QueryGatewayConnectionsUseCase } from '../application/use-cases/query-gateway-connections.use-case.js';
import { UpdateGatewayConnectionUseCase } from '../application/use-cases/update-gateway-connection.use-case.js';
import {
  CreateGatewayConnectionDto,
  GatewayConnectionDto,
  GatewayConnectionListDto,
  PaymentProviderListDto,
  UpdateGatewayConnectionDto,
} from './gateway-connection.dto.js';

const uuid = new ParseUUIDPipe();

@ApiTags(ApiTag.AdminGatewayConnections)
@AdminAuth()
@Controller({ version: '1' })
export class AdminGatewayConnectionsController {
  constructor(
    private readonly createConnection: CreateGatewayConnectionUseCase,
    private readonly queryConnections: QueryGatewayConnectionsUseCase,
    private readonly updateConnection: UpdateGatewayConnectionUseCase,
    private readonly deleteConnection: DeleteGatewayConnectionUseCase,
    private readonly registry: ProviderRegistry,
    private readonly config: AppConfig,
  ) {}

  @Get('admin/providers')
  @ApiOperation({
    operationId: 'listPaymentProviders',
    summary: 'List available payment providers',
    description:
      'The gateway adapters in this deployment, what they can do, and which credential fields they need.',
  })
  @ApiOkResponse({
    type: PaymentProviderListDto,
    description: 'Available providers.',
  })
  @ApiStandardErrors(401)
  listProviders(): PaymentProviderListDto {
    return {
      items: this.registry.list().map((provider) => {
        const capabilities = provider.capabilities();
        return {
          name: provider.name,
          refunds: capabilities.refunds,
          partialRefunds: capabilities.partialRefunds,
          connectedAccounts: capabilities.connectedAccounts,
          currencies: [...capabilities.currencies],
          methods: [...capabilities.methods],
          credentialFields: [...capabilities.credentialFields],
        };
      }),
    };
  }

  @Post('admin/client-apps/:clientAppId/gateway-connections')
  @ApiOperation({
    operationId: 'createGatewayConnection',
    summary: 'Add gateway credentials for a client app',
    description:
      'The provider checks the credentials, then they are encrypted (AES-256-GCM) before storage. They are never returned. Priority and fallback decide which connection a payment uses.',
  })
  @ApiBody({
    type: CreateGatewayConnectionDto,
    examples: {
      'Kashier test connection': {
        value: {
          provider: 'kashier',
          mode: 'test',
          label: 'Kashier test account',
          credentials: {
            secretKey: '<kashier test secret key>',
            apiKey: '<kashier test payment api key>',
            merchantId: 'MID-12345-678',
          },
          priority: 10,
          supportedCurrencies: ['EGP'],
        },
      },
      'Fake gateway for local testing': {
        value: {
          provider: 'fake',
          mode: 'test',
          credentials: {},
          priority: 20,
        },
      },
      'Fake gateway that is always down (test fallback)': {
        value: {
          provider: 'fake',
          mode: 'test',
          credentials: { behaviour: 'unavailable' },
          priority: 1,
        },
      },
    },
  })
  @ApiCreatedResponse({
    type: GatewayConnectionDto,
    description: 'Created. No credentials in the response.',
  })
  @ApiStandardErrors(400, 401, 404, 422)
  async create(
    @Param('clientAppId', uuid) clientAppId: string,
    @Body() body: CreateGatewayConnectionDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<GatewayConnectionDto> {
    return this.toDto(
      await this.createConnection.execute(clientAppId, body, admin),
    );
  }

  @Get('admin/client-apps/:clientAppId/gateway-connections')
  @ApiOperation({
    operationId: 'listGatewayConnections',
    summary: "List a client app's gateway connections",
    description:
      'Sorted by priority (the order payments try them). Never includes credentials.',
  })
  @ApiOkResponse({
    type: GatewayConnectionListDto,
    description: 'The connections.',
  })
  @ApiStandardErrors(400, 401, 404)
  async list(
    @Param('clientAppId', uuid) clientAppId: string,
  ): Promise<GatewayConnectionListDto> {
    const items = await this.queryConnections.list(clientAppId);
    return { items: items.map((item) => this.toDto(item)) };
  }

  @Get('admin/client-apps/:clientAppId/gateway-connections/:connectionId')
  @ApiOperation({
    operationId: 'getGatewayConnection',
    summary: 'Get a gateway connection',
    description: 'Settings and webhook URL. Never includes credentials.',
  })
  @ApiOkResponse({ type: GatewayConnectionDto, description: 'The connection.' })
  @ApiStandardErrors(400, 401, 404)
  async get(
    @Param('clientAppId', uuid) clientAppId: string,
    @Param('connectionId', uuid) connectionId: string,
  ): Promise<GatewayConnectionDto> {
    return this.toDto(
      await this.queryConnections.get(clientAppId, connectionId),
    );
  }

  @Patch('admin/client-apps/:clientAppId/gateway-connections/:connectionId')
  @ApiOperation({
    operationId: 'updateGatewayConnection',
    summary: 'Change routing or replace credentials',
    description:
      'Enable or disable, change priority or fallback, currencies, connected accounts, or replace the credentials. This is how an app switches gateway without a deploy.',
  })
  @ApiBody({
    type: UpdateGatewayConnectionDto,
    examples: {
      'Make this the primary connection': { value: { priority: 1 } },
      'Switch off': { value: { isEnabled: false } },
      'Use as fallback': { value: { isFallback: true, priority: 50 } },
    },
  })
  @ApiOkResponse({
    type: GatewayConnectionDto,
    description: 'The updated connection.',
  })
  @ApiStandardErrors(400, 401, 404, 422)
  async update(
    @Param('clientAppId', uuid) clientAppId: string,
    @Param('connectionId', uuid) connectionId: string,
    @Body() body: UpdateGatewayConnectionDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<GatewayConnectionDto> {
    return this.toDto(
      await this.updateConnection.execute(
        clientAppId,
        connectionId,
        body,
        admin,
      ),
    );
  }

  @Delete('admin/client-apps/:clientAppId/gateway-connections/:connectionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'deleteGatewayConnection',
    summary: 'Delete an unused gateway connection',
    description:
      'Refused (409) once payments went through it, because they still point to it. Disable it instead.',
  })
  @ApiNoContentResponse({ description: 'Deleted.' })
  @ApiStandardErrors(400, 401, 404, 409)
  async delete(
    @Param('clientAppId', uuid) clientAppId: string,
    @Param('connectionId', uuid) connectionId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<void> {
    await this.deleteConnection.execute(clientAppId, connectionId, admin);
  }

  private toDto(connection: GatewayConnectionRecord): GatewayConnectionDto {
    return {
      id: connection.id,
      clientAppId: connection.clientAppId,
      provider: connection.provider,
      mode: connection.mode,
      label: connection.label,
      isEnabled: connection.isEnabled,
      priority: connection.priority,
      isFallback: connection.isFallback,
      supportedCurrencies: [...connection.supportedCurrencies],
      supportsConnectedAccounts: connection.supportsConnectedAccounts,
      credentialsConfigured: true,
      webhookUrl: providerWebhookUrl(
        this.config.publicBaseUrl,
        connection,
        // A connection whose adapter is not loaded here (for example "fake" in production)
        // still shows the classic URL.
        this.registry.has(connection.provider)
          ? this.registry.get(connection.provider).capabilities().webhook
              .routing
          : 'per-connection-url',
      ),
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }
}
