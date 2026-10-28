/**
 * Port for the raw inbound webhook log (ProviderWebhookEvent). Every delivery is stored first,
 * then its outcome is recorded. The dedupe key (provider:transaction:status) is only set once an
 * event is verified and handled, so a forged event can never block the real one, and a delivery
 * that failed halfway can be processed again when the gateway retries.
 */
export abstract class ProviderWebhookEventRepository {
  /** Stores the delivery as RECEIVED and returns its id. */
  abstract record(input: {
    provider: string;
    gatewayConnectionId: string | null;
    payload: unknown;
  }): Promise<string>;

  abstract markRejected(
    id: string,
    reason: string,
    signatureValid: boolean | null,
  ): Promise<void>;

  /** True when an event with this dedupe key was already processed or ignored. */
  abstract isAlreadyHandled(dedupeKey: string): Promise<boolean>;

  /** PROCESSED or IGNORED, with the dedupe key. Returns "duplicate" if another delivery claimed it first. */
  abstract markHandled(
    id: string,
    outcome: {
      status: 'PROCESSED' | 'IGNORED';
      dedupeKey: string | null;
      eventType: string;
      note?: string;
      paymentId?: string;
      attemptId?: string;
    },
  ): Promise<'ok' | 'duplicate'>;

  /** Verified, but could not be finished (for example the gateway check failed). No dedupe key. */
  abstract markFailed(
    id: string,
    outcome: {
      eventType: string;
      error: string;
      paymentId?: string;
      attemptId?: string;
    },
  ): Promise<void>;
}
