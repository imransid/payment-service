/** One audited action: who did what to which thing, with its state before and after. */
export interface AuditEntry {
  /** "admin" or "admin:<name>" (from x-admin-actor). */
  actor: string;
  /** Dotted verb, for example "client_app.created". */
  action: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  correlationId?: string;
}

export interface AuditLogRecord extends AuditEntry {
  id: string;
  createdAt: Date;
}

/**
 * Port for writing and reading the audit log. Secrets in before/after are masked by the
 * implementation, so callers can pass whole records without thinking about it.
 * Joins the current UnitOfWork transaction: if the change rolls back, so does its audit entry.
 */
export abstract class AuditTrail {
  abstract record(entry: AuditEntry): Promise<void>;

  abstract list(filter: {
    entityType?: string;
    entityId?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: AuditLogRecord[]; total: number }>;
}
