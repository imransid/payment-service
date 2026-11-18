import { Module } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import { CLOCK, type Clock } from '../../shared/domain/clock.js';
import { HttpClient } from '../../shared/infrastructure/http/http-client.js';
import { ClientAppsModule } from '../client-apps/client-apps.module.js';
import { CredentialsCipher } from './application/credentials-cipher.js';
import { GatewayConnectionRepository } from './application/gateway-connection.repository.js';
import { GatewaySelector } from './application/gateway-selector.js';
import { ProviderRegistry } from './application/provider-registry.js';
import { ProviderSettingsRepository } from './application/provider-settings.repository.js';
import { CreateGatewayConnectionUseCase } from './application/use-cases/create-gateway-connection.use-case.js';
import { DeleteGatewayConnectionUseCase } from './application/use-cases/delete-gateway-connection.use-case.js';
import { PreviewRoutingUseCase } from './application/use-cases/preview-routing.use-case.js';
import { SetProviderStatusUseCase } from './application/use-cases/set-provider-status.use-case.js';
import { QueryGatewayConnectionsUseCase } from './application/use-cases/query-gateway-connections.use-case.js';
import { UpdateGatewayConnectionUseCase } from './application/use-cases/update-gateway-connection.use-case.js';
import { EncryptedCredentialsCipher } from './infrastructure/encrypted-credentials-cipher.js';
import { PrismaGatewayConnectionRepository } from './infrastructure/prisma-gateway-connection.repository.js';
import { PrismaProviderSettingsRepository } from './infrastructure/prisma-provider-settings.repository.js';
import { AdminGatewayConnectionsController } from './interface/admin-gateway-connections.controller.js';
import { FakePaymentProvider } from './providers/fake/fake-payment.provider.js';
import { KashierPaymentProvider } from './providers/kashier/kashier.provider.js';
import { TelrPaymentProvider } from './providers/telr/telr.provider.js';

@Module({
  imports: [ClientAppsModule],
  controllers: [AdminGatewayConnectionsController],
  providers: [
    { provide: CredentialsCipher, useClass: EncryptedCredentialsCipher },
    {
      provide: GatewayConnectionRepository,
      useClass: PrismaGatewayConnectionRepository,
    },
    {
      provide: ProviderSettingsRepository,
      useClass: PrismaProviderSettingsRepository,
    },

    // Gateway adapters. To add a gateway: write its adapter in providers/<name>/,
    // add it here, and add it to the ProviderRegistry list below.
    {
      provide: KashierPaymentProvider,
      useFactory: (http: HttpClient) => new KashierPaymentProvider(http),
      inject: [HttpClient],
    },
    {
      provide: TelrPaymentProvider,
      useFactory: (http: HttpClient) => new TelrPaymentProvider(http),
      inject: [HttpClient],
    },
    {
      provide: FakePaymentProvider,
      useFactory: (config: AppConfig, clock: Clock) =>
        new FakePaymentProvider(config.publicBaseUrl, clock),
      inject: [AppConfig, CLOCK],
    },
    {
      provide: ProviderRegistry,
      useFactory: (
        config: AppConfig,
        kashier: KashierPaymentProvider,
        telr: TelrPaymentProvider,
        fake: FakePaymentProvider,
      ) =>
        new ProviderRegistry([
          kashier,
          telr,
          // The fake gateway only exists where FAKE_PROVIDER_ENABLED=true (never in production).
          ...(config.fakeProviderEnabled ? [fake] : []),
        ]),
      inject: [
        AppConfig,
        KashierPaymentProvider,
        TelrPaymentProvider,
        FakePaymentProvider,
      ],
    },

    GatewaySelector,
    CreateGatewayConnectionUseCase,
    QueryGatewayConnectionsUseCase,
    UpdateGatewayConnectionUseCase,
    DeleteGatewayConnectionUseCase,
    SetProviderStatusUseCase,
    PreviewRoutingUseCase,
  ],
  exports: [
    ProviderRegistry,
    GatewaySelector,
    GatewayConnectionRepository,
    ProviderSettingsRepository,
    CredentialsCipher,
    FakePaymentProvider,
  ],
})
export class GatewaysModule {}
