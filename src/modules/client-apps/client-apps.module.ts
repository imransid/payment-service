import { Module } from '@nestjs/common';
import { ClientAppRepository } from './application/client-app.repository.js';
import { AddReturnOriginUseCase } from './application/use-cases/add-return-origin.use-case.js';
import { AuthenticateApiKeyUseCase } from './application/use-cases/authenticate-api-key.use-case.js';
import { CreateClientAppUseCase } from './application/use-cases/create-client-app.use-case.js';
import { DeleteClientAppUseCase } from './application/use-cases/delete-client-app.use-case.js';
import { GetClientAppUseCase } from './application/use-cases/get-client-app.use-case.js';
import { IssueApiKeyUseCase } from './application/use-cases/issue-api-key.use-case.js';
import { ListClientAppsUseCase } from './application/use-cases/list-client-apps.use-case.js';
import { RemoveReturnOriginUseCase } from './application/use-cases/remove-return-origin.use-case.js';
import { RevokeApiKeyUseCase } from './application/use-cases/revoke-api-key.use-case.js';
import { RotateApiKeyUseCase } from './application/use-cases/rotate-api-key.use-case.js';
import { UpdateClientAppUseCase } from './application/use-cases/update-client-app.use-case.js';
import { PrismaClientAppRepository } from './infrastructure/prisma-client-app.repository.js';
import { AdminClientAppsController } from './interface/admin-client-apps.controller.js';
import { ApiKeyGuard } from './interface/api-key.guard.js';
import { ClientAppController } from './interface/client-app.controller.js';
import { AdminWebhookEndpointController } from './interface/admin-webhook-endpoint.controller.js';
import { RemoveWebhookEndpointUseCase } from './application/use-cases/remove-webhook-endpoint.use-case.js';
import { RotateWebhookSecretUseCase } from './application/use-cases/rotate-webhook-secret.use-case.js';
import { SetWebhookEndpointUseCase } from './application/use-cases/set-webhook-endpoint.use-case.js';
import { WebhookEndpointReader } from './application/webhook-endpoint-reader.js';

@Module({
  controllers: [
    ClientAppController,
    AdminClientAppsController,
    AdminWebhookEndpointController,
  ],
  providers: [
    { provide: ClientAppRepository, useClass: PrismaClientAppRepository },
    CreateClientAppUseCase,
    ListClientAppsUseCase,
    GetClientAppUseCase,
    UpdateClientAppUseCase,
    DeleteClientAppUseCase,
    IssueApiKeyUseCase,
    RotateApiKeyUseCase,
    RevokeApiKeyUseCase,
    AddReturnOriginUseCase,
    RemoveReturnOriginUseCase,
    AuthenticateApiKeyUseCase,
    ApiKeyGuard,
    WebhookEndpointReader,
    SetWebhookEndpointUseCase,
    RotateWebhookSecretUseCase,
    RemoveWebhookEndpointUseCase,
  ],
  // Other modules protect their client endpoints with ApiKeyGuard and read client app settings.
  exports: [
    ApiKeyGuard,
    AuthenticateApiKeyUseCase,
    ClientAppRepository,
    WebhookEndpointReader,
  ],
})
export class ClientAppsModule {}
