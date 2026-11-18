/** Domain events from spec section 5. Each becomes an outbox row, then a signed webhook to the client app. */
export const PAYMENT_EVENT_TYPES = [
  'PaymentCreated',
  'PaymentOnHold',
  'PaymentSucceeded',
  'PaymentFailed',
  'PaymentExpired',
  'PaymentCancelled',
  'PaymentRequiresReview',
  'PaymentRefunded',
  'RefundFailed',
] as const;
export type PaymentEventType = (typeof PAYMENT_EVENT_TYPES)[number];

export interface PaymentDomainEvent {
  type: PaymentEventType;
  paymentId: string;
  clientAppId: string;
  occurredAt: Date;
  /** Event specific details, plain JSON. A snapshot of the payment is added when writing the outbox. */
  data: Record<string, unknown>;
}

/** The name client apps see in webhooks: PaymentSucceeded becomes "payment.succeeded". */
export function webhookEventName(type: PaymentEventType): string {
  if (type === 'RefundFailed') return 'payment.refund_failed';
  return `payment.${type
    .replace(/^Payment/, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()}`;
}
