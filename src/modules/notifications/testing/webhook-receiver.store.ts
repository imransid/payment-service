import { Injectable } from '@nestjs/common';

export interface ReceivedWebhook {
  receivedAt: Date;
  clientAppId: string;
  eventId: string | null;
  type: string | null;
  paymentId: string | null;
  signatureValid: boolean;
  /** The parsed body, or the raw text when it was not JSON. */
  body: unknown;
}

const MAX_ENTRIES = 500;

/** In memory on purpose: a local testing aid, emptied on restart, never used in production. */
@Injectable()
export class WebhookReceiverStore {
  private readonly entries: ReceivedWebhook[] = [];

  add(entry: ReceivedWebhook): void {
    this.entries.unshift(entry);
    this.entries.length = Math.min(this.entries.length, MAX_ENTRIES);
  }

  /** Newest first. */
  list(filter: {
    clientAppId: string;
    paymentId?: string;
    type?: string;
  }): ReceivedWebhook[] {
    return this.entries.filter(
      (entry) =>
        entry.clientAppId === filter.clientAppId &&
        (!filter.paymentId || entry.paymentId === filter.paymentId) &&
        (!filter.type || entry.type === filter.type),
    );
  }
}
