/** Who is doing an admin action, and the request's correlation id. Passed to use cases for the audit log. */
export interface AuditContext {
  /** "admin" or "admin:<name>" (from the optional x-admin-actor header). */
  actor: string;
  correlationId?: string;
}
