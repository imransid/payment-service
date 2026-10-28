import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import type { AuditContext } from '../../../shared/application/audit-context.js';
import {
  AdminAuth,
  CurrentAdmin,
} from '../../../shared/interface/auth/admin-auth.decorator.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import type { WebhookEndpointRecord } from '../application/client-app.repository.js';
import { RemoveWebhookEndpointUseCase } from '../application/use-cases/remove-webhook-endpoint.use-case.js';
import { RotateWebhookSecretUseCase } from '../application/use-cases/rotate-webhook-secret.use-case.js';
import { SetWebhookEndpointUseCase } from '../application/use-cases/set-webhook-endpoint.use-case.js';
import { WebhookEndpointReader } from '../application/webhook-endpoint-reader.js';

export class SetWebhookEndpointDto {
  /** https URL of the client app that receives payment events (http only for localhost, locally). */
  @ApiProperty({
    example: 'https://gostyle.example.com/hooks/payments',
    maxLength: 2000,
  })
  @IsString()
  @MaxLength(2000)
  url: string;

  /** false pauses deliveries; events are then marked SKIPPED and can be resent later. */
  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isEnabled: boolean = true;
}

export class WebhookEndpointDto {
  @ApiProperty({ example: 'https://gostyle.example.com/hooks/payments' })
  url: string;

  @ApiProperty({ example: true })
  isEnabled: boolean;

  /**
   * The signing secret, shown only when it is created or rotated. Store it now: use it to
   * check the x-payment-signature header of every webhook.
   */
  @ApiPropertyOptional({
    example: 'whsec_Q2hhbmdlTWVJbkdpdEhpc3RvcnlJc05vdEFTZWNyZXQ',
    nullable: true,
    type: String,
  })
  signingSecret: string | null;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  secretRotatedAt: Date;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2026-10-28T10:00:00.000Z' })
  updatedAt: Date;
}

const uuid = new ParseUUIDPipe();

@ApiTags(ApiTag.AdminClientApps)
@AdminAuth()
@Controller({
  path: 'admin/client-apps/:clientAppId/webhook-endpoint',
  version: '1',
})
export class AdminWebhookEndpointController {
  constructor(
    private readonly setEndpoint: SetWebhookEndpointUseCase,
    private readonly rotateSecret: RotateWebhookSecretUseCase,
    private readonly removeEndpoint: RemoveWebhookEndpointUseCase,
    private readonly reader: WebhookEndpointReader,
  ) {}

  @Put()
  @ApiOperation({
    operationId: 'setWebhookEndpoint',
    summary: "Set the client app's webhook URL",
    description:
      'Where signed payment events are sent. The first call creates a signing secret and returns it once (signingSecret). Later calls change the URL or pause deliveries and keep the secret.',
  })
  @ApiBody({
    type: SetWebhookEndpointDto,
    examples: {
      'Production URL': {
        value: { url: 'https://gostyle.example.com/hooks/payments' },
      },
      'Pause deliveries': {
        value: {
          url: 'https://gostyle.example.com/hooks/payments',
          isEnabled: false,
        },
      },
    },
  })
  @ApiOkResponse({
    type: WebhookEndpointDto,
    description: 'Saved. signingSecret only on creation.',
  })
  @ApiStandardErrors(400, 401, 404, 422)
  async set(
    @Param('clientAppId', uuid) clientAppId: string,
    @Body() body: SetWebhookEndpointDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<WebhookEndpointDto> {
    const { endpoint, signingSecret } = await this.setEndpoint.execute(
      clientAppId,
      { url: body.url, isEnabled: body.isEnabled },
      admin,
    );
    return toDto(endpoint, signingSecret);
  }

  @Get()
  @ApiOperation({
    operationId: 'getWebhookEndpoint',
    summary: "Get the client app's webhook URL",
    description: 'URL and status. The signing secret is never shown here.',
  })
  @ApiOkResponse({
    type: WebhookEndpointDto,
    description: 'The webhook endpoint.',
  })
  @ApiStandardErrors(400, 401, 404)
  async get(
    @Param('clientAppId', uuid) clientAppId: string,
  ): Promise<WebhookEndpointDto> {
    return toDto(await this.reader.get(clientAppId), null);
  }

  @Post('rotate-secret')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'rotateWebhookSecret',
    summary: 'Rotate the webhook signing secret',
    description:
      'Creates a new signing secret and returns it once. The old one stops working at once, so update the client app right after.',
  })
  @ApiOkResponse({
    type: WebhookEndpointDto,
    description: 'Rotated. signingSecret is the new secret.',
  })
  @ApiStandardErrors(400, 401, 404)
  async rotate(
    @Param('clientAppId', uuid) clientAppId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<WebhookEndpointDto> {
    const { endpoint, signingSecret } = await this.rotateSecret.execute(
      clientAppId,
      admin,
    );
    return toDto(endpoint, signingSecret);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'removeWebhookEndpoint',
    summary: 'Remove the webhook URL',
    description:
      'No more webhooks are sent. New events are marked SKIPPED and can be resent later.',
  })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiStandardErrors(400, 401, 404)
  async remove(
    @Param('clientAppId', uuid) clientAppId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<void> {
    await this.removeEndpoint.execute(clientAppId, admin);
  }
}

function toDto(
  endpoint: WebhookEndpointRecord,
  signingSecret: string | null,
): WebhookEndpointDto {
  return {
    url: endpoint.url,
    isEnabled: endpoint.isEnabled,
    signingSecret,
    secretRotatedAt: endpoint.secretRotatedAt,
    createdAt: endpoint.createdAt,
    updatedAt: endpoint.updatedAt,
  };
}
