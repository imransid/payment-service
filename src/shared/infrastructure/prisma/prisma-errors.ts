/**
 * True when Prisma rejected a write because of a unique constraint (error code P2002).
 * Checked by code instead of class, so it works the same for every driver adapter.
 * Note: in Postgres a failed statement aborts the surrounding transaction, so after this error
 * the use case must stop (throw), not carry on inside the same transaction.
 */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}
