import type { Money } from '../../../../shared/domain/money.js';
import type { ProviderRefundResult } from '../../application/payment-provider.port.js';

// Kashier refunds, from the docs (sources for every field: docs/learning/phase-10-refunds.md).
// Request (OpenAPI RefundRequest, and the refunds guide):
//   { "apiOperation": "REFUND", "reason": "...", "transaction": { "amount": 3 } }
//   "transaction.amount is optional. Omit it for a full refund; send it for a partial one."
//   The OpenAPI schema marks "transaction" as required, so we always send it with the amount:
//   a full refund is simply the full amount, which the docs allow ("must not be more than the
//   original transaction amount"). The amount is a number in major units (10 = 10.00 EGP).
// Response (OpenAPI OrderOperationResult; example in test/fixtures/kashier/refund-response.json):
//   { "response": { "status": "SUCCESS", "transactionId": "TX-69827599", ... }, "messages": {...}, "status": "SUCCESS" }
//   "The top-level status is SUCCESS when Kashier processed the request"; refund statuses are
//   SUCCESS, FAILURE and PENDING (refunds guide).

export function kashierRefundBody(
  amount: Money,
  reason: string | undefined,
): Record<string, unknown> {
  return {
    apiOperation: 'REFUND',
    ...(reason ? { reason } : {}),
    transaction: { amount: Number(amount.toMajorString()) },
  };
}

// The OpenAPI text says response.status can hold the order state after the refund
// ("for example PARTIALLY_REFUNDED after a partial refund"); the published example has SUCCESS there.
const REFUNDED_ORDER_STATES = new Set(['REFUNDED', 'PARTIALLY_REFUNDED']);

/**
 * Reads a 2xx refund answer. Unknown words count as PENDING: a refund is never marked done or
 * failed on a value we do not know; an admin settles it after checking the Kashier dashboard.
 */
export function parseKashierRefundResponse(
  body: unknown,
): ProviderRefundResult {
  const envelope = asRecord(body);
  const response = asRecord(envelope['response']);
  const outer = asString(envelope['status']);
  const inner = asString(response['status']);
  const providerRefundId =
    asString(response['transactionId']) ?? asString(envelope['transactionId']);
  // Only these few fields are kept: the full answer contains masked card data and bank details.
  const raw = {
    status: outer ?? null,
    responseStatus: inner ?? null,
    transactionId: providerRefundId ?? null,
  };

  if (outer === 'FAILURE' || inner === 'FAILURE') {
    const gatewayCode = asString(response['gatewayCode']);
    return {
      status: 'FAILED',
      providerRefundId,
      failureCode: gatewayCode ? `KASHIER_${gatewayCode}` : 'KASHIER_FAILURE',
      failureMessage:
        asString(asRecord(envelope['messages'])['en']) ??
        'Kashier could not process the refund',
      raw,
    };
  }
  if (
    outer === 'SUCCESS' &&
    (inner === 'SUCCESS' || (inner && REFUNDED_ORDER_STATES.has(inner)))
  ) {
    return { status: 'SUCCEEDED', providerRefundId, raw };
  }
  return { status: 'PENDING', providerRefundId, raw };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}
