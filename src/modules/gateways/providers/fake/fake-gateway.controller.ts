import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';
import type { Response } from 'express';
import { DomainError } from '../../../../shared/domain/domain-error.js';
import { ApiStandardErrors } from '../../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../../shared/interface/swagger/api-tags.js';
import {
  type FakeOutcome,
  FakePaymentProvider,
  type FakeSession,
} from './fake-payment.provider.js';

const OUTCOMES = ['success', 'failure', 'expire', 'cancel'] as const;

export class CompleteFakeCheckoutDto {
  /** What the pretend customer does. */
  @ApiProperty({ example: 'success', enum: OUTCOMES })
  @IsIn(OUTCOMES)
  outcome: FakeOutcome;

  /** Pay a different amount (minor units) to test the amount check. Default: the full amount. */
  @ApiPropertyOptional({ example: 5000, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  paidAmountMinor?: number;
}

export class FakeCheckoutSessionDto {
  @ApiProperty({ example: 'fake_sess_4a1b9c2d-...' })
  sessionId: string;

  @ApiProperty({
    example: 'SUCCEEDED',
    enum: ['PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'CANCELLED'],
  })
  status: string;

  /** Where the browser goes next: our checkout return endpoint. */
  @ApiProperty({ example: 'http://localhost:8086/v1/checkout/return/9b2c...' })
  returnUrl: string;
}

/**
 * The fake gateway's "hosted checkout". Only registered when FAKE_PROVIDER_ENABLED=true
 * (never in production). Browsers get a small page with pay or decline buttons; Postman and
 * the e2e tests call the JSON endpoint instead.
 */
@ApiTags(ApiTag.TestingFakeGateway)
@Controller({ path: 'testing/fake-gateway/sessions', version: '1' })
export class FakeGatewayController {
  constructor(private readonly fake: FakePaymentProvider) {}

  @Get(':sessionId')
  @Header('content-type', 'text/html; charset=utf-8')
  @ApiOperation({
    operationId: 'showFakeCheckout',
    summary: 'Fake checkout page (browser)',
    description:
      'The checkoutUrl of a fake payment. Shows the amount and links to pay or decline, like a real hosted checkout.',
  })
  @ApiOkResponse({
    description: 'An HTML page.',
    content: { 'text/html': { schema: { type: 'string' } } },
  })
  @ApiStandardErrors(404)
  showCheckout(@Param('sessionId') sessionId: string): string {
    const session = this.session(sessionId);
    const link = (outcome: FakeOutcome, label: string) =>
      `<a href="/v1/testing/fake-gateway/sessions/${encodeURIComponent(session.sessionId)}/pay?outcome=${outcome}">${label}</a>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>Fake checkout</title></head>
<body style="font-family: sans-serif; max-width: 30rem; margin: 3rem auto">
<h1>Fake gateway checkout</h1>
<p>Amount: <strong>${session.amount.toString()}</strong> (status: ${session.status})</p>
<p>${link('success', 'Pay')} | ${link('failure', 'Decline')} | ${link('cancel', 'Cancel')}</p>
<p><small>Test only. No money moves.</small></p></body></html>`;
  }

  @Get(':sessionId/pay')
  @ApiOperation({
    operationId: 'payFakeCheckout',
    summary: 'Fake checkout: customer clicks pay or decline (browser)',
    description:
      'Completes the fake session, then redirects (303) to our checkout return endpoint, like a real gateway does.',
  })
  @ApiResponse({
    status: 303,
    description: 'Redirect to the checkout return endpoint.',
  })
  @ApiStandardErrors(400, 404, 422)
  pay(
    @Param('sessionId') sessionId: string,
    @Query() query: CompleteFakeCheckoutDto,
    @Res() res: Response,
  ): void {
    const session = this.fake.complete(
      sessionId,
      query.outcome,
      query.paidAmountMinor,
    );
    res.redirect(303, session.returnUrl);
  }

  @Post(':sessionId/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'completeFakeCheckout',
    summary: 'Fake checkout: complete a session (API)',
    description:
      'For Postman and tests: does what the customer would do on the page. Then call the checkout return URL (or GET the payment after a sync) to see the result.',
  })
  @ApiOkResponse({
    type: FakeCheckoutSessionDto,
    description: 'The completed fake session.',
  })
  @ApiStandardErrors(400, 404, 422)
  complete(
    @Param('sessionId') sessionId: string,
    @Body() body: CompleteFakeCheckoutDto,
  ): FakeCheckoutSessionDto {
    const session = this.fake.complete(
      sessionId,
      body.outcome,
      body.paidAmountMinor,
    );
    return {
      sessionId: session.sessionId,
      status: session.status,
      returnUrl: session.returnUrl,
    };
  }

  private session(sessionId: string): FakeSession {
    const session = this.fake.getSession(sessionId);
    if (!session) {
      throw new DomainError(
        'FAKE_SESSION_NOT_FOUND',
        'Unknown fake checkout session',
      );
    }
    return session;
  }
}
