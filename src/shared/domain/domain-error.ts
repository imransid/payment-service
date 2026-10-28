/**
 * A broken business rule, for example an illegal status change or a refund larger than the payment.
 * Pure TypeScript on purpose: the domain layer never imports NestJS or HTTP code.
 * The interface layer maps the code to an HTTP status (see shared/interface/errors/domain-error-status.ts).
 */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
