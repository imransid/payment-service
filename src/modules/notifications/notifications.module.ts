import { Module } from '@nestjs/common';
import { ClientAppsModule } from '../client-apps/client-apps.module.js';
import { OutboxRelay } from './application/outbox-relay.js';
import { OutboxRepository } from './application/outbox.repository.js';
import { ResendWebhookEventUseCase } from './application/use-cases/resend-webhook-event.use-case.js';
import { WebhookSender } from './application/webhook-sender.js';
import { HttpWebhookSender } from './infrastructure/http-webhook-sender.js';
import { OutboxRelayJob } from './infrastructure/outbox-relay.job.js';
import { PrismaOutboxRepository } from './infrastructure/prisma-outbox.repository.js';
import { AdminWebhookDeliveriesController } from './interface/admin-webhook-deliveries.controller.js';

/**
 * Outbound webhooks to client apps: the outbox relay (sends events written by other modules
 * into outbox_events), delivery records, and the admin API to inspect and resend them.
 */
@Module({
  imports: [ClientAppsModule],
  controllers: [AdminWebhookDeliveriesController],
  providers: [
    { provide: OutboxRepository, useClass: PrismaOutboxRepository },
    { provide: WebhookSender, useClass: HttpWebhookSender },
    OutboxRelay,
    OutboxRelayJob,
    ResendWebhookEventUseCase,
  ],
  exports: [OutboxRelay],
})
export class NotificationsModule {}
