import { SchedulerRegistry } from '@nestjs/schedule';
import type { PinoLogger } from 'nestjs-pino';
import type { AppConfig } from '../../../config/app-config.js';
import { JobScheduler, type ScheduledJob } from './job-scheduler.js';

function makeScheduler(jobsEnabled: boolean) {
  const registry = new SchedulerRegistry();
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  };
  const scheduler = new JobScheduler(
    registry,
    { jobsEnabled } as AppConfig,
    logger as unknown as PinoLogger,
  );
  return { scheduler, registry, logger };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('JobScheduler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the job on its interval when jobs are enabled', async () => {
    vi.useFakeTimers();
    const { scheduler, registry } = makeScheduler(true);
    const run = vi.fn().mockResolvedValue(undefined);

    scheduler.schedule({ name: 'relay', intervalSeconds: 5, run });
    await vi.advanceTimersByTimeAsync(15_000);

    expect(run).toHaveBeenCalledTimes(3);
    expect(registry.getIntervals()).toEqual(['relay']);
    await scheduler.onModuleDestroy();
  });

  it('schedules nothing when jobs are disabled', async () => {
    vi.useFakeTimers();
    const { scheduler, registry } = makeScheduler(false);
    const run = vi.fn().mockResolvedValue(undefined);

    scheduler.schedule({ name: 'relay', intervalSeconds: 5, run });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(run).not.toHaveBeenCalled();
    expect(registry.getIntervals()).toEqual([]);
  });

  it('never runs a job while its previous run is still going', async () => {
    const { scheduler } = makeScheduler(true);
    const slow = deferred();
    const run = vi.fn().mockReturnValue(slow.promise);
    const job: ScheduledJob = { name: 'relay', intervalSeconds: 5, run };

    const first = scheduler.tick(job);
    const second = scheduler.tick(job);
    slow.resolve();
    await Promise.all([first, second]);
    await scheduler.tick(job);

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('logs a failing run and keeps going', async () => {
    const { scheduler, logger } = makeScheduler(true);
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('database down'))
      .mockResolvedValue(undefined);
    const job: ScheduledJob = { name: 'relay', intervalSeconds: 5, run };

    await scheduler.tick(job);
    await scheduler.tick(job);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('stops the timers and waits for a running job on shutdown', async () => {
    vi.useFakeTimers();
    const { scheduler, registry } = makeScheduler(true);
    const slow = deferred();
    let finished = false;
    const run = vi.fn().mockImplementation(async () => {
      await slow.promise;
      finished = true;
    });

    scheduler.schedule({ name: 'relay', intervalSeconds: 5, run });
    await vi.advanceTimersByTimeAsync(5_000);
    const shutdown = scheduler.onModuleDestroy();
    slow.resolve();
    await shutdown;

    expect(finished).toBe(true);
    expect(registry.getIntervals()).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
