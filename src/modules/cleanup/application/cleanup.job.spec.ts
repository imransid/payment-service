import type { PinoLogger } from 'nestjs-pino';
import type { AppConfig } from '../../../config/app-config.js';
import type { Clock } from '../../../shared/domain/clock.js';
import { CleanupJob } from './cleanup.job.js';
import { CleanupRepository } from './cleanup.repository.js';

const NOW = new Date('2026-10-28T12:00:00.000Z');

class RecordingRepository extends CleanupRepository {
  cutoffs: Record<string, Date> = {};
  deleteIdempotencyRecords(createdBefore: Date): Promise<number> {
    this.cutoffs['idempotency'] = createdBefore;
    return Promise.resolve(3);
  }
  deleteProviderWebhookEvents(createdBefore: Date): Promise<number> {
    this.cutoffs['webhookEvents'] = createdBefore;
    return Promise.resolve(2);
  }
  deleteFinishedOutboxEvents(createdBefore: Date): Promise<number> {
    this.cutoffs['outbox'] = createdBefore;
    return Promise.resolve(1);
  }
}

describe('CleanupJob', () => {
  function setup() {
    const repository = new RecordingRepository();
    const clock: Clock = { now: () => new Date(NOW) };
    const config = {
      cleanup: {
        intervalMinutes: 60,
        idempotencyRetentionHours: 24,
        webhookEventRetentionDays: 90,
        outboxRetentionDays: 30,
      },
    } as AppConfig;
    const logger = { setContext: vi.fn(), info: vi.fn() };
    const job = new CleanupJob(
      repository,
      config,
      clock,
      logger as unknown as PinoLogger,
    );
    return { job, repository, logger };
  }

  it('deletes each kind of row older than its own retention', async () => {
    const { job, repository } = setup();

    await job.runOnce();

    expect(repository.cutoffs).toEqual({
      idempotency: new Date('2026-10-27T12:00:00.000Z'),
      webhookEvents: new Date('2026-07-30T12:00:00.000Z'),
      outbox: new Date('2026-09-28T12:00:00.000Z'),
    });
  });

  it('reports and logs how many rows went', async () => {
    const { job, logger } = setup();

    const summary = await job.runOnce();

    expect(summary).toEqual({
      idempotencyRecords: 3,
      providerWebhookEvents: 2,
      outboxEvents: 1,
    });
    expect(logger.info).toHaveBeenCalledWith(summary, 'Cleanup run');
  });
});
