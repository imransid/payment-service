import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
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
import { CancelPaymentUseCase } from '../application/use-cases/cancel-payment.use-case.js';
import { CreatePaymentUseCase } from '../application/use-cases/create-payment.use-case.js';
import { GetPaymentUseCase } from '../application/use-cases/get-payment.use-case.js';
import { RetryPaymentUseCase } from '../application/use-cases/retry-payment.use-case.js';
import {
  CreatePaymentDto,
  CreatePaymentResponseDto,
  FindPaymentQueryDto,
  PaymentDto,
  RetryPaymentDto,
} from './payment.dto.js';
import { toCreatePaymentResponse, toPaymentDto } from './payment.mapper.js';

const uuid = new ParseUUIDPipe();

@ApiTags(ApiTag.Payments)
@ClientAppAuth()
@Controller({ path: 'payments', version: '1' })
export class PaymentsController {
  constructor(
    private readonly createPayment: CreatePaymentUseCase,
    private readonly getPayment: GetPaymentUseCase,
    private readonly retryPayment: RetryPaymentUseCase,
    private readonly cancelPayment: CancelPaymentUseCase,
  ) {}

  @Post()
  @Idempotent()
  @ApiOperation({
    operationId: 'createPayment',
    summary: 'Create a payment and its checkout',
    description:
      'Creates the payment and a hosted checkout at a gateway chosen by your routing rules (or the provider you name). Send the customer to checkoutUrl. Then wait for our webhook or call GET /v1/payments/{id}: the return redirect alone is only a hint. If no gateway can create a checkout, the payment is still saved and you get 502 with its paymentId: call retry later.',
  })
  @ApiBody({
    type: CreatePaymentDto,
    examples: {
      'Create EGP payment with Kashier': {
        value: {
          externalOrderId: 'order_10045',
          amount: 10000,
          currency: 'EGP',
          customer: { email: 'customer@example.com', reference: 'cust_8842' },
          description: 'Haircut and blow dry',
          returnUrl: 'https://gostyle.example.com/orders/10045/paid',
          provider: 'kashier',
          language: 'en',
        },
      },
      'Marketplace payment for a salon (Go Style)': {
        value: {
          externalOrderId: 'order_10046',
          amount: 25000,
          currency: 'EGP',
          customer: { email: 'customer@example.com', reference: 'cust_8842' },
          returnUrl: 'https://gostyle.example.com/orders/10046/paid',
          payee: { reference: 'salon_17', providerAccountRef: 'MID-452-644' },
        },
      },
      'Fake gateway (local testing)': {
        value: {
          externalOrderId: 'order_local_1',
          amount: 5000,
          currency: 'EGP',
          customer: { email: 'customer@example.com', reference: 'cust_1' },
          returnUrl: 'https://example.com/done',
          provider: 'fake',
        },
      },
    },
  })
  @ApiCreatedResponse({
    type: CreatePaymentResponseDto,
    description: 'Created, with a checkout to send the customer to.',
  })
  @ApiStandardErrors(400, 401, 409, 422, 429, 502)
  async create(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Body() body: CreatePaymentDto,
  ): Promise<CreatePaymentResponseDto> {
    const payment = await this.createPayment.execute(clientApp, {
      externalOrderId: body.externalOrderId,
      amountMinor: body.amount,
      currency: body.currency,
      customer: {
        email: body.customer.email,
        reference: body.customer.reference,
        name: body.customer.name,
        phone: body.customer.phone,
      },
      description: body.description,
      metadata: body.metadata,
      returnUrl: body.returnUrl,
      provider: body.provider,
      language: body.language,
      payee: body.payee
        ? {
            reference: body.payee.reference,
            providerAccountRef: body.payee.providerAccountRef,
          }
        : undefined,
    });
    return toCreatePaymentResponse(payment);
  }

  @Get()
  @ApiOperation({
    operationId: 'findPaymentByExternalOrderId',
    summary: 'Find a payment by your own order id',
    description: 'There is at most one payment per order id.',
  })
  @ApiOkResponse({
    type: PaymentDto,
    description: 'The payment of that order.',
  })
  @ApiStandardErrors(400, 401, 404)
  async findByOrder(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Query() query: FindPaymentQueryDto,
  ): Promise<PaymentDto> {
    return toPaymentDto(
      await this.getPayment.byExternalOrderId(clientApp, query.externalOrderId),
    );
  }

  @Get(':paymentId')
  @ApiOperation({
    operationId: 'getPayment',
    summary: 'Get a payment',
    description:
      'The payment with its attempts and refunds. Use this (or our webhook) to confirm the final status. No secrets or raw gateway data.',
  })
  @ApiOkResponse({ type: PaymentDto, description: 'The payment.' })
  @ApiStandardErrors(400, 401, 404)
  async get(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Param('paymentId', uuid) paymentId: string,
  ): Promise<PaymentDto> {
    return toPaymentDto(await this.getPayment.byId(clientApp, paymentId));
  }

  @Post(':paymentId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'retryPayment',
    summary: 'Start a new checkout for a failed or expired payment',
    description:
      'Works for FAILED and EXPIRED payments, and for CREATED ones where no gateway could start a checkout. You may switch provider. The payment id stays the same.',
  })
  @ApiBody({
    type: RetryPaymentDto,
    examples: {
      'Same routing as before': { value: {} },
      'Switch to Kashier': { value: { provider: 'kashier' } },
    },
  })
  @ApiOkResponse({
    type: PaymentDto,
    description: 'The payment with its new checkout.',
  })
  @ApiStandardErrors(400, 401, 404, 409, 422, 502)
  async retry(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Param('paymentId', uuid) paymentId: string,
    @Body() body: RetryPaymentDto,
  ): Promise<PaymentDto> {
    return toPaymentDto(
      await this.retryPayment.execute(clientApp, paymentId, body),
    );
  }

  @Post(':paymentId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelPayment',
    summary: 'Cancel a payment that has not succeeded',
    description:
      'Works for CREATED and PENDING payments. If the customer still pays the open checkout, the payment goes to REQUIRES_REVIEW (never silently ignored).',
  })
  @ApiOkResponse({ type: PaymentDto, description: 'The cancelled payment.' })
  @ApiStandardErrors(400, 401, 404, 409)
  async cancel(
    @CurrentClientApp() clientApp: AuthenticatedClientApp,
    @Param('paymentId', uuid) paymentId: string,
  ): Promise<PaymentDto> {
    return toPaymentDto(await this.cancelPayment.execute(clientApp, paymentId));
  }
}
