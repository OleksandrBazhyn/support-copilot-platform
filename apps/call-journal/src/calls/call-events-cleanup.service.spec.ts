import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { CallEventsCleanupService } from './call-events-cleanup.service.js';
import type { CallsService } from './calls.service.js';

describe('CallEventsCleanupService (D-86)', () => {
  const calls = { purgeEvents: vi.fn() };
  const create = (nodeEnv = 'production') =>
    new CallEventsCleanupService(
      calls as unknown as CallsService,
      {
        get: (key: string) =>
          ({ NODE_ENV: nodeEnv, EVENTS_KEEP_DAYS: 90 })[key],
      } as unknown as ConfigService<Env, true>,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    calls.purgeEvents.mockResolvedValue(3);
  });

  afterEach(() => vi.restoreAllMocks());

  it('deletes the events older than EVENTS_KEEP_DAYS', async () => {
    await create().purge();

    expect(calls.purgeEvents).toHaveBeenCalledWith(90);
  });

  it('does nothing in development or tests', async () => {
    await create('development').purge();
    await create('test').purge();

    expect(calls.purgeEvents).not.toHaveBeenCalled();
  });

  it('never fails the schedule when the purge fails', async () => {
    calls.purgeEvents.mockRejectedValue(new Error('database is locked'));
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(create().purge()).resolves.toBeUndefined();

    // the class of the error, not its text
    expect(String(error.mock.calls[0]?.[0])).not.toContain('locked');
  });
});
