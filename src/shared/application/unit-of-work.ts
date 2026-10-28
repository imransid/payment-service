/**
 * Runs work in one database transaction: everything inside either commits together or not at all.
 * Use cases call it; repositories join the current transaction automatically, so a use case can,
 * for example, change a payment and write its outbox event atomically without passing a transaction around.
 * An abstract class (not an interface) so it can be the injection token.
 */
export abstract class UnitOfWork {
  abstract run<T>(work: () => Promise<T>): Promise<T>;
}
