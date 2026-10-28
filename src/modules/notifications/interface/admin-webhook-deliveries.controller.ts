import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuditContext } from '../../../shared/application/audit-context.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  AdminAuth,
  CurrentAdmin,
} from '../../../shared/interface/auth/admin-auth.decorator.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { OutboxRepository } from '../application/outbox.repository.js';
import { ResendWebhookEventUseCase } from '../application/use-cases/resend-webhook-event.use-case.js';
import {
  ListWebhookDeliveriesQueryDto,
  ListWebhookEventsQueryDto,
  ResendWebhookResultDto,
  WebhookDeliveryListDto,
  WebhookEventDetailDto,
  WebhookEventListDto,
} from './webhook-event.dto.js';
import {
  toWebhookDeliveryDto,
  toWebhookEventDto,
} from './webhook-event.mapper.js';

const uuid = new ParseUUIDPipe();

@ApiTags(ApiTag.AdminWebhookDeliveries)
@AdminAuth()
@Controller({ path: 'admin', version: '1' })
export class AdminWebhookDeliveriesController {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly resend: ResendWebhookEventUseCase,
  ) {}

  @Get('webhook-events')
  @ApiOperation({
    operationId: 'listWebhookEvents',
    summary: 'List webhook events',
    description:
      'Events waiting for, or done with, delivery to client apps, newest first. Filter by client app, status (FAILED shows the ones that gave up), payment or type.',
  })
  @ApiOkResponse({
    type: WebhookEventListDto,
    description: 'A page of webhook events.',
  })
  @ApiStandardErrors(400, 401)
  async listEvents(
    @Query() query: ListWebhookEventsQueryDto,
  ): Promise<WebhookEventListDto> {
    const { items, total } = await this.outbox.listEvents({
      clientAppId: query.clientAppId,
      status: query.status,
      aggregateId: query.paymentId,
      eventType: query.type,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: items.map(toWebhookEventDto),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  @Get('webhook-events/:eventId')
  @ApiOperation({
    operationId: 'getWebhookEvent',
    summary: 'Get a webhook event and its deliveries',
    description:
      'The event, what the client app receives (data), and every delivery with its HTTP status, answer and timing.',
  })
  @ApiOkResponse({
    type: WebhookEventDetailDto,
    description: 'The event with its deliveries.',
  })
  @ApiStandardErrors(400, 401, 404)
  async getEvent(
    @Param('eventId', uuid) eventId: string,
  ): Promise<WebhookEventDetailDto> {
    const event = await this.outbox.findById(eventId);
    if (!event) {
      throw new DomainError(
        'WEBHOOK_EVENT_NOT_FOUND',
        'No webhook event with this id',
      );
    }
    const deliveries = await this.outbox.findDeliveries(eventId);
    return Object.assign(toWebhookEventDto(event), {
      deliveries: deliveries.map(toWebhookDeliveryDto),
    });
  }

  @Post('webhook-events/:eventId/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'resendWebhookEvent',
    summary: 'Resend a webhook event now',
    description:
      'Sends the event again right now, whatever its status, with the same id and body and a fresh signature. Answers 200 even when the client app fails: check delivery.succeeded. A success marks the event DELIVERED. Audit logged.',
  })
  @ApiOkResponse({
    type: ResendWebhookResultDto,
    description: 'The resend was made. delivery.succeeded tells if it worked.',
  })
  @ApiStandardErrors(400, 401, 404, 409)
  async resendEvent(
    @Param('eventId', uuid) eventId: string,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<ResendWebhookResultDto> {
    const { event, delivery } = await this.resend.execute(eventId, admin);
    return {
      event: toWebhookEventDto(event),
      delivery: toWebhookDeliveryDto(delivery),
    };
  }

  @Get('webhook-deliveries')
  @ApiOperation({
    operationId: 'listWebhookDeliveries',
    summary: 'List webhook deliveries',
    description:
      'Every HTTP call made to client app webhook URLs, newest first. Filter by client app, event, or succeeded=false to see failures.',
  })
  @ApiOkResponse({
    type: WebhookDeliveryListDto,
    description: 'A page of deliveries.',
  })
  @ApiStandardErrors(400, 401)
  async listDeliveries(
    @Query() query: ListWebhookDeliveriesQueryDto,
  ): Promise<WebhookDeliveryListDto> {
    const { items, total } = await this.outbox.listDeliveries({
      clientAppId: query.clientAppId,
      outboxEventId: query.eventId,
      succeeded: query.succeeded,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: items.map(toWebhookDeliveryDto),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }
}
