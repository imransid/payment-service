import { Module } from '@nestjs/common';
import { GatewaysModule } from '../../gateways.module.js';
import { FakeGatewayController } from './fake-gateway.controller.js';

/**
 * The fake gateway's checkout endpoints. AppModule loads this module only when
 * FAKE_PROVIDER_ENABLED=true, so in production these routes do not exist at all.
 */
@Module({
  imports: [GatewaysModule],
  controllers: [FakeGatewayController],
})
export class FakeGatewayModule {}
