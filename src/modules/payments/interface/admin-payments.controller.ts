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
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuditContext } from '../../../shared/application/audit-context.js';
import {
  AdminAuth,
  CurrentAdmin,
} from '../../../shared/interface/auth/admin-auth.decorator.js';
import { ApiStandardErrors } from '../../../shared/interface/swagger/api-standard-errors.decorator.js';
import { ApiTag } from '../../../shared/interface/swagger/api-tags.js';
import { loadPaymentForAdmin } from '../application/payment-lookup.js';
import { ResolvePaymentReviewUseCase } from '../application/use-cases/resolve-payment-review.use-case.js';
import { ResolvePendingRefundUseCase } from '../application/use-cases/resolve-pending-refund.use-case.js';
import { PaymentRepository } from '../domain/payment.repository.js';
import {
  AdminListPaymentsQueryDto,
  AdminPaymentDto,
  AdminPaymentListDto,
  ResolvePendingRefundDto,
  ResolveReviewDto,
} from './admin-payment.dto.js';
import { toAdminPaymentDto } from './payment.mapper.js';

const uuid = new ParseUUIDPipe();

@ApiTags(ApiTag.AdminPayments)
@AdminAuth()
@Controller({ path: 'admin/payments', version: '1' })
export class AdminPaymentsController {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly resolveReview: ResolvePaymentReviewUseCase,
    private readonly resolveRefund: ResolvePendingRefundUseCase,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'adminListPayments',
    summary: 'Search payments across client apps',
    description:
      'Newest first. status=REQUIRES_REVIEW lists the payments waiting for a decision; hasPendingRefund=true lists refunds the gateway never confirmed.',
  })
  @ApiOkResponse({
    type: AdminPaymentListDto,
    description: 'A page of payments.',
  })
  @ApiStandardErrors(400, 401)
  async list(
    @Query() query: AdminListPaymentsQueryDto,
  ): Promise<AdminPaymentListDto> {
    const { items, total } = await this.payments.search({
      clientAppId: query.clientAppId,
      status: query.status,
      mode: query.mode,
      externalOrderId: query.externalOrderId,
      hasPendingRefund: query.hasPendingRefund,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: items.map(toAdminPaymentDto),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  @Get(':paymentId')
  @ApiOperation({
    operationId: 'adminGetPayment',
    summary: 'Get any payment',
    description:
      'Any client app. Includes the gateway references (session, order and transaction ids, refund ids) to look the payment up in the gateway dashboard.',
  })
  @ApiOkResponse({ type: AdminPaymentDto, description: 'The payment.' })
  @ApiStandardErrors(400, 401, 404)
  async get(
    @Param('paymentId', uuid) paymentId: string,
  ): Promise<AdminPaymentDto> {
    return toAdminPaymentDto(
      await loadPaymentForAdmin(this.payments, paymentId),
    );
  }

  @Post(':paymentId/resolve-review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'resolvePaymentReview',
    summary: 'Resolve a payment in REQUIRES_REVIEW',
    description:
      'After checking the gateway: SUCCEEDED (keep the money), CANCELLED (no money kept) or REFUNDED (already refunded at the gateway; needs gatewayRefundReference; no gateway call). A note is required. Audit logged; the client app gets the webhook for the new status.',
  })
  @ApiBody({
    type: ResolveReviewDto,
    examples: {
      'Keep the payment': {
        value: {
          target: 'SUCCEEDED',
          note: 'Amount matches the Kashier dashboard',
        },
      },
      'Refunded in the Kashier dashboard': {
        value: {
          target: 'REFUNDED',
          note: 'Double charge refunded by hand',
          gatewayRefundReference: 'TX-69827600',
        },
      },
    },
  })
  @ApiOkResponse({ type: AdminPaymentDto, description: 'Resolved.' })
  @ApiStandardErrors(400, 401, 404, 409, 422)
  async resolve(
    @Param('paymentId', uuid) paymentId: string,
    @Body() body: ResolveReviewDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<AdminPaymentDto> {
    const payment = await this.resolveReview.execute(
      paymentId,
      {
        target: body.target,
        note: body.note,
        gatewayRefundReference: body.gatewayRefundReference,
      },
      admin,
    );
    return toAdminPaymentDto(payment);
  }

  @Post(':paymentId/refunds/:refundId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'resolvePendingRefund',
    summary: 'Settle a refund stuck in PENDING',
    description:
      'For a refund the gateway never confirmed (it said pending, or did not answer). Check the gateway dashboard, then set SUCCEEDED (with the gateway refund id, unless it already has one) or FAILED (frees the amount again). A note is required. Audit logged; the client app gets payment.refunded or payment.refund_failed.',
  })
  @ApiBody({
    type: ResolvePendingRefundDto,
    examples: {
      'Refund went through': {
        value: {
          outcome: 'SUCCEEDED',
          note: 'Shows as refunded in the Kashier dashboard',
          gatewayRefundReference: 'TX-69827600',
        },
      },
      'Refund never happened': {
        value: {
          outcome: 'FAILED',
          note: 'Not in the Kashier dashboard after 24 hours',
        },
      },
    },
  })
  @ApiOkResponse({ type: AdminPaymentDto, description: 'Settled.' })
  @ApiStandardErrors(400, 401, 404, 409, 422)
  async resolvePendingRefund(
    @Param('paymentId', uuid) paymentId: string,
    @Param('refundId', uuid) refundId: string,
    @Body() body: ResolvePendingRefundDto,
    @CurrentAdmin() admin: AuditContext,
  ): Promise<AdminPaymentDto> {
    const payment = await this.resolveRefund.execute(
      paymentId,
      refundId,
      {
        outcome: body.outcome,
        note: body.note,
        gatewayRefundReference: body.gatewayRefundReference,
      },
      admin,
    );
    return toAdminPaymentDto(payment);
  }
}
