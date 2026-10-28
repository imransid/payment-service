import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedClientApp } from '../../../shared/application/authenticated-client-app.js';
import { Idempotent } from '../../../shared/interface/idempotency/idempotency.interceptor.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import {
  ClientAppAuth,
  CurrentClientApp,
} from '../../client-apps/interface/api-key.guard.js';
import { CreateRefundUseCase } from '../application/use-cases/create-refund.use-case.js';
import { GetRefundUseCase } from '../application/use-cases/get-refund.use-case.js';
import { PaymentRefundDto } from './payment.dto.js';
import { toPaymentDto, toRefundDto } from './payment.mapper.js';
import { CreateRefundDto, CreateRefundResponseDto } from './refund.dto.js';

const uuid = new ParseUUIDPipe();

@ApiTags(ApiTag.Refunds)
@ClientAppAuth()
@Controller({ path: 'payments/:paymentId/refunds', version: '1' })
export class RefundsController {
  constructor(
    private readonly createRefund: CreateRefundUseCase,
    private readonly getRefund: GetRefundUseCase,
  ) {}

  @Post()
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    operationId: 'createRefund',
    summary: 'Refund a payment, in full or in part',
    description:
      'Refunds a SUCCEEDED or PARTIALLY_REFUNDED payment through the gateway that took it. Leave out amount to refund everything still refundable. Always check status in the answer: SUCCEEDED (done), FAILED (nothing moved, see refund.failureMessage) or PENDING (the gateway has not confirmed yet; the amount stays reserved and a webhook follows). Never more than was paid, also with refunds still in progress.',
  })
  @ApiBody({
    type: CreateRefundDto,
    examples: {
      'Partial refund': {
        value: { amount: 2500, reason: 'Customer returned one item' },
      },
      'Full refund (everything still refundable)': {
        value: { reason: 'Booking cancelled' },
      },
    },
  })
  @ApiCreatedResponse({
    type: CreateRefundResponseDto,
    description:
      'The refund was created. Its status says whether the money moved.',
  })
  @ApiStandardErrors(400, 401, 404, 409, 422)
  async create(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Param('paymentId', uuid) paymentId: string,
    @Body() body: CreateRefundDto,
  ): Promise<CreateRefundResponseDto> {
    const { payment, refund } = await this.createRefund.execute(
      clientApp,
      paymentId,
      { amount: body.amount, reason: body.reason },
    );
    return {
      refundId: refund.id,
      status: refund.status,
      refund: toRefundDto(refund),
      payment: toPaymentDto(payment),
    };
  }

  @Get(':refundId')
  @ApiOperation({
    operationId: 'getRefund',
    summary: 'Get one refund',
    description:
      'The current status of a refund of one of your payments. Useful for a refund that was PENDING.',
  })
  @ApiOkResponse({ type: PaymentRefundDto, description: 'The refund.' })
  @ApiStandardErrors(400, 401, 404)
  async get(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Param('paymentId', uuid) paymentId: string,
    @Param('refundId', uuid) refundId: string,
  ): Promise<PaymentRefundDto> {
    const { refund } = await this.getRefund.execute(
      clientApp,
      paymentId,
      refundId,
    );
    return toRefundDto(refund);
  }
}
