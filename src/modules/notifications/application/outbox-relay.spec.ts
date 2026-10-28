import type { PinoLogger } from 'nestjs-pino';
import type { AppConfig } from '../../../config/app-config.js';
import type { UnitOfWork } from '../../../shared/application/unit-of-work.js';
import type { Clock } from '../../../shared/domain/clock.js';
import type {
  DeliveryEndpoint,
  WebhookEndpointReader,
} from '../../client-apps/application/webhook-endpoint-reader.js';
import { OutboxRelay } from './outbox-relay.js';
import {
  type NewWebhookDelivery,
  type OutboxEventRecord,
  OutboxRepository,
  type Page,
  type WebhookDeliveryRecord,
} from './outbox.repository.js';
import type {
  WebhookMessage,
  WebhookSender,
  WebhookSendResult,
} from './webhook-sender.js';

const START = new Date('2026-10-28T10:00:00.000Z');
const APP = 'app-1';

class FakeClock implements Clock {
  constructor(private current: Date) {}
  now(): Date {
    return new Date(this.current);
  }
  advanceSeconds(seconds: number): void {
    this.current = new Date(this.current.getTime() + seconds * 1000);
  }
}

/** Same rules as the Prisma version, in memory. */
class InMemoryOutbox extends OutboxRepository {
  events = new Map<string, OutboxEventRecord>();
  deliveries: WebhookDeliveryRecord[] = [];
  lastLeaseUntil: Date | null = null;

  add(id: string, overrides: Partial<OutboxEventRecord> = {}): void {
    this.events.set(id, {
      id,
      clientAppId: APP,
      aggregateType: 'payment',
      aggregateId: `pay-${id}`,
      eventType: 'payment.succeeded',
      payload: { paymentId: `pay-${id}`, status: 'SUCCEEDED' },
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: START,
      lastError: null,
      deliveredAt: null,
      createdAt: START,
      updatedAt: START,
      ...overrides,
    });
  }

  get(id: string): OutboxEventRecord {
    const event = this.events.get(id);
    if (!event) throw new Error(`no event ${id}`);
    return event;
  }

  claimDue(
    now: Date,
    limit: number,
    leaseUntil: Date,
  ): Promise<OutboxEventRecord[]> {
    this.lastLeaseUntil = leaseUntil;
    const due = [...this.events.values()]
      .filter((e) => e.status === 'PENDING' && e.nextAttemptAt <= now)
      .slice(0, limit);
    for (const event of due) event.nextAttemptAt = leaseUntil;
    return Promise.resolve(due.map((e) => ({ ...e })));
  }

  recordDelivery(delivery: NewWebhookDelivery): Promise<WebhookDeliveryRecord> {
    const record: WebhookDeliveryRecord = {
      ...delivery,
      id: `d${this.deliveries.length + 1}`,
      attemptNumber:
        this.deliveries.filter(
          (d) => d.outboxEventId === delivery.outboxEventId,
        ).length + 1,
      createdAt: START,
    };
    this.deliveries.push(record);
    return Promise.resolve(record);
  }

  markDelivered(id: string, at: Date, attempts: number): Promise<void> {
    Object.assign(this.get(id), {
      status: 'DELIVERED',
      deliveredAt: at,
      attempts,
      lastError: null,
    });
    return Promise.resolve();
  }

  scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    error: string,
  ): Promise<void> {
    const event = this.get(id);
    if (event.status === 'PENDING') {
      Object.assign(event, { attempts, nextAttemptAt, lastError: error });
    }
    return Promise.resolve();
  }

  markFailed(id: string, attempts: number, error: string): Promise<void> {
    const event = this.get(id);
    if (event.status === 'PENDING') {
      Object.assign(event, { status: 'FAILED', attempts, lastError: error });
    }
    return Promise.resolve();
  }

  markSkipped(id: string, reason: string): Promise<void> {
    const event = this.get(id);
    if (event.status === 'PENDING') {
      Object.assign(event, { status: 'SKIPPED', lastError: reason });
    }
    return Promise.resolve();
  }

  findById(id: string): Promise<OutboxEventRecord | null> {
    return Promise.resolve(this.events.get(id) ?? null);
  }

  findDeliveries(outboxEventId: string): Promise<WebhookDeliveryRecord[]> {
    return Promise.resolve(
      this.deliveries.filter((d) => d.outboxEventId === outboxEventId),
    );
  }

  listEvents(): Promise<Page<OutboxEventRecord>> {
    return Promise.resolve({ items: [], total: 0 });
  }

  listDeliveries(): Promise<Page<WebhookDeliveryRecord>> {
    return Promise.resolve({ items: [], total: 0 });
  }
}

class FakeSender implements WebhookSender {
  sent: WebhookMessage[] = [];
  answers: WebhookSendResult[] = [];

  send(message: WebhookMessage): Promise<WebhookSendResult> {
    this.sent.push(message);
    return Promise.resolve(
      this.answers.shift() ?? {
        succeeded: true,
        responseStatus: 200,
        responseBody: 'ok',
        error: null,
        durationMs: 12,
      },
    );
  }

  failNext(times: number, error = 'HTTP 500'): void {
    for (let i = 0; i < times; i++) {
      this.answers.push({
        succeeded: false,
        responseStatus: 500,
        responseBody: 'boom',
        error,
        durationMs: 12,
      });
    }
  }
}

function setup(
  options: {
    endpoint?: DeliveryEndpoint | null;
    maxAttempts?: number;
    batchSize?: number;
  } = {},
) {
  const outbox = new InMemoryOutbox();
  const sender = new FakeSender();
  const clock = new FakeClock(START);
  const endpoint =
    options.endpoint === undefined
      ? {
          url: 'https://shop.example.com/hooks',
          isEnabled: true,
          signingSecret: 'whsec_test',
        }
      : options.endpoint;
  const endpoints = {
    getForDelivery: vi.fn().mockResolvedValue(endpoint),
  };
  const unitOfWork = { run: <T>(work: () => Promise<T>) => work() };
  const config = {
    outbox: {
      batchSize: options.batchSize ?? 20,
      maxAttempts: options.maxAttempts ?? 12,
      webhookTimeoutMs: 10_000,
      intervalSeconds: 5,
    },
  };
  const logger = { setContext: vi.fn(), info: vi.fn(), error: vi.fn() };
  const relay = new OutboxRelay(
    outbox,
    endpoints as unknown as WebhookEndpointReader,
    sender,
    unitOfWork as unknown as UnitOfWork,
    config as unknown as AppConfig,
    clock,
    logger as unknown as PinoLogger,
  );
  return { relay, outbox, sender, clock, endpoints, logger };
}

describe('OutboxRelay', () => {
  it('sends a due event as { id, type, createdAt, data } and marks it DELIVERED', async () => {
    const { relay, outbox, sender } = setup();
    outbox.add('e1');

    const summary = await relay.runOnce();

    expect(summary).toMatchObject({ claimed: 1, delivered: 1 });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      url: 'https://shop.example.com/hooks',
      signingSecret: 'whsec_test',
      eventId: 'e1',
    });
    expect(JSON.parse(sender.sent[0].body)).toEqual({
      id: 'e1',
      type: 'payment.succeeded',
      createdAt: START.toISOString(),
      data: { paymentId: 'pay-e1', status: 'SUCCEEDED' },
    });
    expect(outbox.get('e1')).toMatchObject({
      status: 'DELIVERED',
      attempts: 1,
      deliveredAt: START,
    });
    expect(outbox.deliveries).toEqual([
      expect.objectContaining({
        outboxEventId: 'e1',
        attemptNumber: 1,
        isManualResend: false,
        succeeded: true,
        responseStatus: 200,
      }),
    ]);
  });

  it('does not send an event that is not due yet', async () => {
    const { relay, outbox, sender } = setup();
    outbox.add('e1', { nextAttemptAt: new Date(START.getTime() + 1000) });

    expect(await relay.runOnce()).toMatchObject({ claimed: 0 });
    expect(sender.sent).toHaveLength(0);
  });

  it('retries a failed delivery with a growing wait: 30 s, then 60 s', async () => {
    const { relay, outbox, sender, clock } = setup();
    outbox.add('e1');
    sender.failNext(2);

    expect(await relay.runOnce()).toMatchObject({ retried: 1 });
    expect(outbox.get('e1')).toMatchObject({
      status: 'PENDING',
      attempts: 1,
      lastError: 'HTTP 500',
      nextAttemptAt: new Date(START.getTime() + 30_000),
    });

    clock.advanceSeconds(29);
    expect(await relay.runOnce()).toMatchObject({ claimed: 0 });

    clock.advanceSeconds(1);
    expect(await relay.runOnce()).toMatchObject({ retried: 1 });
    expect(outbox.get('e1')).toMatchObject({
      attempts: 2,
      nextAttemptAt: new Date(START.getTime() + 30_000 + 60_000),
    });

    clock.advanceSeconds(60);
    expect(await relay.runOnce()).toMatchObject({ delivered: 1 });
    expect(outbox.get('e1')).toMatchObject({
      status: 'DELIVERED',
      attempts: 3,
      lastError: null,
    });
    expect(outbox.deliveries.map((d) => d.attemptNumber)).toEqual([1, 2, 3]);
    expect(sender.sent.map((m) => m.eventId)).toEqual(['e1', 'e1', 'e1']);
  });

  it('gives up after the last allowed try and marks the event FAILED', async () => {
    const { relay, outbox, sender } = setup({ maxAttempts: 3 });
    outbox.add('e1', { attempts: 2 });
    sender.failNext(1, 'No answer from shop.example.com in time');

    expect(await relay.runOnce()).toMatchObject({ failed: 1 });
    expect(outbox.get('e1')).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      lastError: 'No answer from shop.example.com in time',
    });
  });

  it('marks the event SKIPPED without sending when the client app has no webhook URL', async () => {
    const { relay, outbox, sender } = setup({ endpoint: null });
    outbox.add('e1');

    expect(await relay.runOnce()).toMatchObject({ skipped: 1 });
    expect(sender.sent).toHaveLength(0);
    expect(outbox.deliveries).toHaveLength(0);
    expect(outbox.get('e1')).toMatchObject({
      status: 'SKIPPED',
      lastError: 'The client app has no webhook endpoint',
    });
  });

  it('marks the event SKIPPED when the webhook URL is paused', async () => {
    const { relay, outbox, sender } = setup({
      endpoint: {
        url: 'https://shop.example.com/hooks',
        isEnabled: false,
        signingSecret: 'whsec_test',
      },
    });
    outbox.add('e1');

    expect(await relay.runOnce()).toMatchObject({ skipped: 1 });
    expect(sender.sent).toHaveLength(0);
    expect(outbox.get('e1').lastError).toBe('The webhook endpoint is paused');
  });

  it('sends at most batchSize events per run, oldest due first', async () => {
    const { relay, outbox, sender } = setup({ batchSize: 2 });
    outbox.add('e1');
    outbox.add('e2');
    outbox.add('e3');

    expect(await relay.runOnce()).toMatchObject({ claimed: 2 });
    expect(sender.sent.map((m) => m.eventId)).toEqual(['e1', 'e2']);
    expect(await relay.runOnce()).toMatchObject({ claimed: 1 });
  });

  it('claims events for longer than the slowest possible run', async () => {
    const { relay, outbox } = setup({ batchSize: 20 });
    outbox.add('e1');

    await relay.runOnce();

    // 20 events x 10 s timeout + 60 s margin.
    expect(outbox.lastLeaseUntil).toEqual(
      new Date(START.getTime() + 20 * 10_000 + 60_000),
    );
  });

  it('keeps going when one event hits an unexpected error, and leaves that event leased', async () => {
    const { relay, outbox, sender, endpoints, logger } = setup();
    outbox.add('e1', { clientAppId: 'broken-app' });
    outbox.add('e2');
    endpoints.getForDelivery.mockImplementation((clientAppId: string) =>
      clientAppId === 'broken-app'
        ? Promise.reject(new Error('cannot decrypt'))
        : Promise.resolve({
            url: 'https://shop.example.com/hooks',
            isEnabled: true,
            signingSecret: 'whsec_test',
          }),
    );

    expect(await relay.runOnce()).toMatchObject({ errors: 1, delivered: 1 });
    expect(sender.sent.map((m) => m.eventId)).toEqual(['e2']);
    expect(outbox.get('e1')).toMatchObject({
      status: 'PENDING',
      nextAttemptAt: outbox.lastLeaseUntil,
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite an event that a manual resend delivered meanwhile', async () => {
    const { relay, outbox, sender } = setup();
    outbox.add('e1');
    sender.send = (message) => {
      sender.sent.push(message);
      // A resend finished while this delivery was still waiting for an answer.
      outbox.get('e1').status = 'DELIVERED';
      return Promise.resolve({
        succeeded: false,
        responseStatus: 500,
        responseBody: null,
        error: 'HTTP 500',
        durationMs: 5,
      });
    };

    await relay.runOnce();

    expect(outbox.get('e1').status).toBe('DELIVERED');
  });
});
