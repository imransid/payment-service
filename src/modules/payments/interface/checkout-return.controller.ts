import { Controller, Get, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../shared/domain/domain-error.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { ProviderRequestError } from '../../gateways/application/provider-request.error.js';
import { PaymentRepository } from '../domain/payment.repository.js';
import { PaymentStatusSync } from '../application/payment-status-sync.js';

/**
 * The gateway sends the customer's browser here after checkout (merchantRedirect).
 * Query parameters the gateway adds are ignored: the real status is asked from the gateway,
 * then the customer is redirected to the client app's returnUrl, which was checked against the
 * app's allowlist when the payment was created (no open redirects).
 */
@ApiTags(ApiTag.Checkout)
@Controller({ path: 'checkout', version: '1' })
export class CheckoutReturnController {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly sync: PaymentStatusSync,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CheckoutReturnController.name);
  }

  @Get('return/:attemptId')
  @ApiOperation({
    operationId: 'handleCheckoutReturn',
    summary: 'Customer comes back from the gateway',
    description:
      "Called by the customer's browser, not by your app. Checks the real status with the gateway, then redirects (303) to your returnUrl with ?paymentId=...&status=... The status in the URL is a hint for your page: confirm it with GET /v1/payments/{id} or our webhook.",
  })
  @ApiResponse({
    status: 303,
    description:
      "Redirect to the client app's returnUrl with paymentId and status.",
  })
  @ApiStandardErrors(400, 404)
  async handleReturn(
    @Param('attemptId', new ParseUUIDPipe()) attemptId: string,
    @Res() res: Response,
  ): Promise<void> {
    const found = await this.payments.findByAttemptId(attemptId);
    if (!found) {
      throw new DomainError('ATTEMPT_NOT_FOUND', 'Unknown checkout');
    }

    let payment = found;
    try {
      payment = await this.sync.syncAttempt(attemptId);
    } catch (error) {
      // The gateway did not answer: send the customer back anyway with the status we know.
      // Webhooks and the reconciliation job will catch up.
      if (!(error instanceof ProviderRequestError)) throw error;
      this.logger.warn(
        { attemptId, provider: error.provider, retryable: error.retryable },
        'Could not confirm the status with the gateway on checkout return',
      );
    }

    const target = new URL(payment.returnUrl);
    target.searchParams.set('paymentId', payment.id);
    target.searchParams.set('status', payment.status);
    res.setHeader('cache-control', 'no-store');
    res.redirect(303, target.toString());
  }
}
