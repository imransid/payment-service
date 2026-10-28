import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  type RawBodyRequest,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { Request, Response } from 'express';
import type { AuthenticatedClientApp } from '../../../shared/application/authenticated-client-app.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { ApiException } from '../../../shared/interface/errors/api-error.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { WebhookEndpointReader } from '../../client-apps/application/webhook-endpoint-reader.js';
import {
  ClientAppAuth,
  CurrentClientApp,
} from '../../client-apps/interface/api-key.guard.js';
import {
  EVENT_ID_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyWebhookSignature,
} from '../application/webhook-signature.js';
import { WebhookReceiverStore } from './webhook-receiver.store.js';

export class ReceiveTestWebhookQueryDto {
  /** Answer with this status instead of 200, to watch retries and FAILED in action. */
  @ApiPropertyOptional({ example: 500, minimum: 400, maximum: 599 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(400)
  @Max(599)
  respondWith?: number;
}

export class ListReceivedTestWebhooksQueryDto {
  @ApiPropertyOptional({
    example: '9a4e2b1c-7d3f-4e8a-b6c5-1f2e3d4c5b6a',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  paymentId?: string;

  @ApiPropertyOptional({ example: 'payment.succeeded' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  type?: string;
}

export class TestWebhookReceiptDto {
  @ApiProperty({ example: true })
  received: boolean;

  @ApiProperty({ example: true })
  signatureValid: boolean;
}

export class ReceivedTestWebhookDto {
  @ApiProperty({ example: '2026-10-28T10:00:01.000Z' })
  receivedAt: Date;

  @ApiPropertyOptional({
    example: '5d0c7c51-1b7e-4b8e-9a43-2f0f3b1f6a10',
    nullable: true,
    type: String,
  })
  eventId: string | null;

  @ApiPropertyOptional({
    example: 'payment.succeeded',
    nullable: true,
    type: String,
  })
  type: string | null;

  @ApiPropertyOptional({
    example: '9a4e2b1c-7d3f-4e8a-b6c5-1f2e3d4c5b6a',
    nullable: true,
    type: String,
  })
  paymentId: string | null;

  /** Whether x-payment-signature matched, checked like a client app should. */
  @ApiProperty({ example: true })
  signatureValid: boolean;

  /** The body as received. */
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: {
      id: '5d0c7c51-1b7e-4b8e-9a43-2f0f3b1f6a10',
      type: 'payment.succeeded',
      createdAt: '2026-10-28T10:00:00.000Z',
      data: {
        paymentId: '9a4e2b1c-7d3f-4e8a-b6c5-1f2e3d4c5b6a',
        status: 'SUCCEEDED',
      },
    },
  })
  body: unknown;
}

export class ReceivedTestWebhookListDto {
  @ApiProperty({ type: [ReceivedTestWebhookDto] })
  items: ReceivedTestWebhookDto[];
}

/**
 * A pretend client app webhook URL, for local testing (Postman, TESTING.md): set the webhook URL
 * of a client app to {baseUrl}/v1/testing/webhook-receiver/{clientAppId}. It checks the signature
 * exactly like a real client app should (401 when wrong) and remembers what it received.
 * Only loaded when FAKE_PROVIDER_ENABLED=true, so it never exists in production.
 */
@ApiTags(ApiTag.TestingWebhookReceiver)
@Controller({ path: 'testing/webhook-receiver', version: '1' })
export class WebhookReceiverController {
  constructor(
    private readonly store: WebhookReceiverStore,
    private readonly endpoints: WebhookEndpointReader,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post(':clientAppId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'receiveTestWebhook',
    summary: 'Receive a webhook (test client app)',
    description:
      'Called by our outbox relay, not by you. Checks x-payment-signature with the signing secret of the client app, then stores the webhook. Add ?respondWith=500 to the webhook URL to make deliveries fail.',
  })
  @ApiOkResponse({
    type: TestWebhookReceiptDto,
    description: 'Received with a valid signature.',
  })
  @ApiStandardErrors(400, 401)
  async receive(
    @Param('clientAppId', new ParseUUIDPipe()) clientAppId: string,
    @Query() query: ReceiveTestWebhookQueryDto,
    @Req() req: RawBodyRequest<Request>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TestWebhookReceiptDto> {
    const rawBody = req.rawBody?.toString('utf8') ?? '';
    const endpoint = await this.endpoints.getForDelivery(clientAppId);
    const signatureValid =
      endpoint !== null &&
      verifyWebhookSignature({
        secret: endpoint.signingSecret,
        rawBody,
        signature: header(req, SIGNATURE_HEADER),
        timestamp: header(req, TIMESTAMP_HEADER),
        nowSeconds: Math.floor(this.clock.now().getTime() / 1000),
      });
    const body = parse(rawBody);
    const data = record(record(body)['data']);
    this.store.add({
      receivedAt: this.clock.now(),
      clientAppId,
      eventId: header(req, EVENT_ID_HEADER) ?? null,
      type: text(record(body)['type']),
      paymentId: text(data['paymentId']),
      signatureValid,
      body,
    });

    if (!signatureValid) {
      throw new ApiException(
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        'The webhook signature is missing, wrong or too old',
      );
    }
    if (query.respondWith) res.status(query.respondWith);
    return { received: true, signatureValid };
  }

  @Get('events')
  @ClientAppAuth()
  @ApiOperation({
    operationId: 'listReceivedTestWebhooks',
    summary: 'List webhooks the test receiver got',
    description:
      'What the test receiver got for your client app, newest first, with the signature check result. Kept in memory until the service restarts.',
  })
  @ApiOkResponse({
    type: ReceivedTestWebhookListDto,
    description: 'Received webhooks, newest first.',
  })
  @ApiStandardErrors(400, 401)
  list(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Query() query: ListReceivedTestWebhooksQueryDto,
  ): ReceivedTestWebhookListDto {
    const items = this.store
      .list({
        clientAppId: clientApp.id,
        paymentId: query.paymentId,
        type: query.type,
      })
      .map(({ clientAppId: _clientAppId, ...rest }) => rest);
    return { items };
  }
}

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function parse(rawBody: string): unknown {
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    return rawBody;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
