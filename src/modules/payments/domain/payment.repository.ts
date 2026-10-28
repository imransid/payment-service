import type { Payment } from './payment.js';
import type { PaymentStatus } from './payment-status.js';

/** Filters for the admin payment search. All optional; results are newest first. */
export interface PaymentSearchFilter {
  clientAppId?: string;
  status?: PaymentStatus;
  mode?: 'test' | 'live';
  externalOrderId?: string;
  /** Only payments with a refund stuck in PENDING (waiting for an admin). */
  hasPendingRefund?: boolean;
  limit: number;
  offset: number;
}

/**
 * Port for storing payments. The Prisma implementation lives in infrastructure/.
 *
 * add() and save() write the aggregate AND its pending domain events (as outbox rows) in one
 * transaction. save() uses optimistic locking: if someone else saved the payment since it was
 * loaded, it throws DomainError CONCURRENT_MODIFICATION and nothing is written.
 */
export abstract class PaymentRepository {
  /** Throws DomainError DUPLICATE_EXTERNAL_ORDER_ID if the app already has a payment for that order. */
  abstract add(payment: Payment): Promise<void>;
  abstract save(payment: Payment): Promise<void>;

  abstract findById(id: string): Promise<Payment | null>;
  /** Tenant-scoped: a payment of another client app is not found. */
  abstract findForClientApp(
    clientAppId: string,
    id: string,
  ): Promise<Payment | null>;
  abstract findByExternalOrderId(
    clientAppId: string,
    externalOrderId: string,
  ): Promise<Payment | null>;
  abstract findByAttemptId(attemptId: string): Promise<Payment | null>;
  /** By the order reference we sent to the gateway (unique per attempt). */
  abstract findByProviderReference(
    providerReference: string,
  ): Promise<Payment | null>;

  /** Admin search across all client apps. */
  abstract search(
    filter: PaymentSearchFilter,
  ): Promise<{ items: Payment[]; total: number }>;

  /** Keeps the gateway's last answer for an attempt (secrets already removed), for debugging. */
  abstract recordProviderResponse(
    attemptId: string,
    raw: Record<string, unknown>,
  ): Promise<void>;
}
