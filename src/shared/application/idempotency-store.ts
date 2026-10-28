/** What happened the last time this Idempotency-Key was used. */
export type IdempotencyBegin =
  /** First use: run the request, then call complete() or release(). */
  | { kind: 'new'; recordId: string }
  /** Same key, same request, already finished: send the stored response again. */
  | { kind: 'replay'; status: number; body: unknown }
  /** Same key, different request: refuse (422). */
  | { kind: 'mismatch' }
  /** Same key, same request, still running: refuse (409), the client should wait. */
  | { kind: 'in_progress' };

/**
 * Stores Idempotency-Key results per client app (spec 8.4): key + clientAppId + request hash + response.
 * Implemented with Prisma in shared/infrastructure/idempotency.
 */
export abstract class IdempotencyStore {
  abstract begin(
    clientAppId: string,
    key: string,
    requestHash: string,
  ): Promise<IdempotencyBegin>;
  abstract complete(
    recordId: string,
    status: number,
    body: unknown,
  ): Promise<void>;
  /** Forgets a key whose request failed without side effects, so the client can retry with it. */
  abstract release(recordId: string): Promise<void>;
}
