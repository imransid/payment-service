import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiException } from '../../../shared/interface/errors/api-error.js';
import { ProviderRegistry } from '../../gateways/application/provider-registry.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { HandleProviderWebhookUseCase } from '../application/handle-provider-webhook.use-case.js';

/**
 * Where gateways post their webhooks. Public (gateways cannot send our API keys): trust comes
 * from the signature, checked with the credentials of the connection named in the URL.
 * Answers 200 with no body as fast as possible. An event already handled gets the status the
 * gateway's webhook profile asks for (Kashier: 409, which it treats as acknowledged). Anything
 * else makes the gateway retry later.
 */
@ApiTags(ApiTag.ProviderWebhooks)
@Controller({ path: 'webhooks', version: '1' })
export class ProviderWebhooksController {
  constructor(
    private readonly handle: HandleProviderWebhookUseCase,
    private readonly registry: ProviderRegistry,
  ) {}

  @Post(':provider/:connectionId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'receiveProviderWebhook',
    summary: 'Receive a webhook from a payment gateway',
    description:
      'Called by the gateway, not by your app. The connection id in the URL picks the credentials used to check the signature (for Kashier: x-kashier-signature, HMAC-SHA256 with the Payment API Key). After a valid webhook the real status is fetched from the gateway before anything changes. A repeated event gets 409 or an empty 200, whichever that gateway expects. Use the webhookUrl shown on the gateway connection.',
  })
  @ApiParam({ name: 'provider', example: 'kashier' })
  @ApiParam({
    name: 'connectionId',
    example: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d',
  })
  @ApiOkResponse({
    description: 'Accepted (processed, or nothing to do). Empty body.',
  })
  @ApiStandardErrors(400, 401, 404, 409, 503)
  async receive(
    @Param('provider') provider: string,
    @Param('connectionId') connectionId: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<void> {
    const result = await this.handle.execute({
      provider,
      connectionId,
      rawBody: req.rawBody ?? Buffer.alloc(0),
      headers: flattenHeaders(req.headers),
      body: req.body as unknown,
    });
    if (result === 'duplicate' && this.duplicateStatus(provider) === 409) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'WEBHOOK_ALREADY_PROCESSED',
        'This event was already processed',
      );
    }
  }

  // A duplicate is only reported after the signature check, so the adapter exists by then.
  private duplicateStatus(provider: string): 200 | 409 {
    return this.registry.has(provider)
      ? this.registry.get(provider).capabilities().webhook.duplicateStatus
      : 409;
  }
}

function flattenHeaders(
  headers: Request['headers'],
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      Array.isArray(value) ? value[0] : value,
    ]),
  );
}
