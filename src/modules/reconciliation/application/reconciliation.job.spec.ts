import type { PinoLogger } from 'nestjs-pino';
import type { AppConfig } from '../../../config/app-config.js';
import type { Clock } from '../../../shared/domain/clock.js';
import type { ProviderRegistry } from '../../gateways/application/provider-registry.js';
import type { PaymentStatusSync } from '../../payments/application/payment-status-sync.js';
import type { Payment } from '../../payments/domain/payment.js';
import { ReconciliationJob } from './reconciliation.job.js';
import {
  type ClaimedAttempt,
  ReconciliationRepository,
} from './reconciliation.repository.js';

const NOW = new Date('2026-10-28T12:00:00.000Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

class FakeClock implements Clock {
  constructor(public current: Date) {}
  now(): Date {
    return new Date(this.current);
  }
}

class StubRepository extends ReconciliationRepository {
  claimed: ClaimedAttempt[] = [];
  lastInput:
    Parameters<ReconciliationRepository['claimAttemptsToCheck']>[0] | null =
    null;
  claimAttemptsToCheck(
    input: Parameters<ReconciliationRepository['claimAttemptsToCheck']>[0],
  ): Promise<ClaimedAttempt[]> {
    this.lastInput = input;
    return Promise.resolve(this.claimed);
  }
}

/**
 * What the gateway sync leaves behind for each attempt: its status, pending reason and checkout
 * expiry. `before` is the status when claimed (default PENDING; EXPIRED for the late sweep).
 */
type AttemptState =
  | {
      status: string;
      expiresAt: Date;
      pendingReason?: string;
      before?: string;
    }
  | Error;

// Kashier closes checkouts at our expiry; Telr does not, so it gets the late sweep.
const registry = {
  list: () => [
    { name: 'kashier', capabilities: () => ({ enforcesCheckoutExpiry: true }) },
    { name: 'telr', capabilities: () => ({ enforcesCheckoutExpiry: false }) },
  ],
} as unknown as ProviderRegistry;

function setup(states: Record<string, AttemptState>) {
  const repository = new StubRepository();
  repository.claimed = Object.entries(states).map(([id, state]) => ({
    id,
    status: state instanceof Error ? 'PENDING' : (state.before ?? 'PENDING'),
  }));
  const sync = {
    syncAttempt: vi.fn((attemptId: string) => {
      const state = states[attemptId];
      if (!state || state instanceof Error) {
        return Promise.reject(state ?? new Error('unknown'));
      }
      return Promise.resolve({
        findAttempt: () => state,
      } as unknown as Payment);
    }),
    applyOutcome: vi.fn().mockResolvedValue({}),
  };
  const config = {
    reconciliation: {
      afterMinutes: 10,
      recheckMinutes: 15,
      batchSize: 50,
      intervalSeconds: 120,
    },
  } as AppConfig;
  const clock = new FakeClock(NOW);
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const job = new ReconciliationJob(
    repository,
    sync as unknown as PaymentStatusSync,
    registry,
    config,
    clock,
    logger as unknown as PinoLogger,
  );
  return { job, repository, sync, clock, logger };
}

describe('ReconciliationJob', () => {
  it('claims attempts older than RECONCILE_AFTER_MINUTES that were not checked within the recheck interval', async () => {
    const { job, repository } = setup({});

    await job.runOnce();

    expect(repository.lastInput).toEqual({
      now: NOW,
      createdBefore: minutes(-10),
      checkedBefore: minutes(-15),
      limit: 50,
      lateSweep: {
        providers: ['telr'],
        expiredAfter: minutes(-24 * 60),
        checkedBefore: minutes(-60),
      },
    });
  });

  it('never expires an attempt the gateway holds for review', async () => {
    const { job, sync } = setup({
      held: {
        status: 'PENDING',
        pendingReason: 'ON_HOLD',
        expiresAt: minutes(-600),
      },
    });

    expect(await job.runOnce()).toMatchObject({ unchanged: 1, expired: 0 });
    expect(sync.applyOutcome).not.toHaveBeenCalled();
  });

  it('late sweep: counts a payment made after we expired the checkout, and leaves an unpaid one alone', async () => {
    const { job, sync } = setup({
      paidLate: {
        before: 'EXPIRED',
        status: 'SUCCEEDED',
        expiresAt: minutes(-90),
      },
      stillUnpaid: {
        before: 'EXPIRED',
        status: 'EXPIRED',
        expiresAt: minutes(-90),
      },
    });

    expect(await job.runOnce()).toMatchObject({ updated: 1, unchanged: 1 });
    expect(sync.applyOutcome).not.toHaveBeenCalled();
  });

  it('applies what the gateway says, through the same status sync as webhooks', async () => {
    const { job, sync } = setup({
      paid: { status: 'SUCCEEDED', expiresAt: minutes(30) },
    });

    const summary = await job.runOnce();

    expect(sync.syncAttempt).toHaveBeenCalledWith('paid');
    expect(summary).toMatchObject({ claimed: 1, updated: 1, expired: 0 });
    expect(sync.applyOutcome).not.toHaveBeenCalled();
  });

  it('leaves a pending attempt alone while its checkout is still open', async () => {
    const { job, sync } = setup({
      open: { status: 'PENDING', expiresAt: minutes(30) },
    });

    expect(await job.runOnce()).toMatchObject({ unchanged: 1 });
    expect(sync.applyOutcome).not.toHaveBeenCalled();
  });

  it('waits 5 minutes of grace after the expiry before giving up', async () => {
    const { job, sync } = setup({
      justExpired: { status: 'PENDING', expiresAt: minutes(-4) },
    });

    expect(await job.runOnce()).toMatchObject({ unchanged: 1 });
    expect(sync.applyOutcome).not.toHaveBeenCalled();
  });

  it('expires an attempt the gateway still calls pending after expiry plus grace', async () => {
    const { job, sync } = setup({
      stale: { status: 'PENDING', expiresAt: minutes(-5) },
    });

    expect(await job.runOnce()).toMatchObject({ expired: 1 });
    expect(sync.applyOutcome).toHaveBeenCalledWith('stale', {
      status: 'EXPIRED',
      failureCode: 'CHECKOUT_EXPIRED',
      failureMessage: 'The checkout expired without a payment',
    });
  });

  it('never expires an attempt when the gateway cannot be asked, and goes on with the next one', async () => {
    const { job, sync, logger } = setup({
      down: new Error('gateway unreachable'),
      stale: { status: 'PENDING', expiresAt: minutes(-60) },
    });

    const summary = await job.runOnce();

    expect(summary).toMatchObject({ claimed: 2, errors: 1, expired: 1 });
    expect(sync.applyOutcome).toHaveBeenCalledTimes(1);
    expect(sync.applyOutcome).toHaveBeenCalledWith('stale', expect.anything());
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('does nothing when there is nothing to check', async () => {
    const { job, sync, logger } = setup({});

    expect(await job.runOnce()).toEqual({
      claimed: 0,
      updated: 0,
      expired: 0,
      unchanged: 0,
      errors: 0,
    });
    expect(sync.syncAttempt).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });
});
