import type { AuthenticatedClientApp } from '../../../shared/application/authenticated-client-app.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import type { Payment } from '../domain/payment.js';
import type { PaymentRepository } from '../domain/payment.repository.js';

/**
 * Loads a payment for a client app. Tenant isolation: the app id comes from the authenticated
 * API key, never from the request. A payment of another app, or of the other mode (a test key
 * asking for a live payment), is simply "not found", so ids of other tenants reveal nothing.
 */
export async function loadPaymentForClient(
  repository: PaymentRepository,
  clientApp: AuthenticatedClientApp,
  paymentId: string,
): Promise<Payment> {
  const payment = await repository.findForClientApp(clientApp.id, paymentId);
  if (!payment || payment.mode !== clientApp.mode) {
    throw new DomainError('PAYMENT_NOT_FOUND', 'Payment not found');
  }
  return payment;
}

/** Loads any payment, for admin actions (no tenant scope: admins see every client app). */
export async function loadPaymentForAdmin(
  repository: PaymentRepository,
  paymentId: string,
): Promise<Payment> {
  const payment = await repository.findById(paymentId);
  if (!payment) {
    throw new DomainError('PAYMENT_NOT_FOUND', 'Payment not found');
  }
  return payment;
}

/**
 * Runs a load-change-save step again when another worker saved the same payment first
 * (optimistic locking). Each try reloads, so the change is applied to the latest state.
 */
export async function retryOnConcurrentModification<T>(
  work: () => Promise<T>,
  tries = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const conflict =
        error instanceof DomainError &&
        error.code === 'CONCURRENT_MODIFICATION';
      if (!conflict || attempt >= tries) throw error;
    }
  }
}
