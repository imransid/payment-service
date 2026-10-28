import { Module } from '@nestjs/common';
import { ClientAppsModule } from '../../client-apps/client-apps.module.js';
import { WebhookReceiverController } from './webhook-receiver.controller.js';
import { WebhookReceiverStore } from './webhook-receiver.store.js';

/**
 * A pretend client app webhook URL for local testing. AppModule loads this module only when
 * FAKE_PROVIDER_ENABLED=true, so in production these routes do not exist at all.
 */
@Module({
  imports: [ClientAppsModule],
  controllers: [WebhookReceiverController],
  providers: [WebhookReceiverStore],
})
export class WebhookReceiverModule {}
