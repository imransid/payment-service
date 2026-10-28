import { Module } from '@nestjs/common';
import { GatewaysModule } from '../gateways/gateways.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { HandleProviderWebhookUseCase } from './application/handle-provider-webhook.use-case.js';
import { ProviderWebhookEventRepository } from './application/provider-webhook-event.repository.js';
import { PrismaProviderWebhookEventRepository } from './infrastructure/prisma-provider-webhook-event.repository.js';
import { ProviderWebhooksController } from './interface/provider-webhooks.controller.js';

@Module({
  imports: [GatewaysModule, PaymentsModule],
  controllers: [ProviderWebhooksController],
  providers: [
    {
      provide: ProviderWebhookEventRepository,
      useClass: PrismaProviderWebhookEventRepository,
    },
    HandleProviderWebhookUseCase,
  ],
})
export class ProviderWebhooksModule {}
