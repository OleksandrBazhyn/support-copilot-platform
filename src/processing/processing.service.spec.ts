import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import type { CallsService } from '../calls/calls.service.js';
import { ProcessingService } from './processing.service.js';

describe('ProcessingService', () => {
  const callsService = {
    releaseStale: vi.fn().mockResolvedValue(0),
    claimNext: vi.fn().mockResolvedValue(null),
  };
  const create = () =>
    new ProcessingService(
      callsService as unknown as CallsService,
      { get: () => ['4550'] } as unknown as ConfigService<Env, true>,
    );

  beforeEach(() => vi.clearAllMocks());

  it('does not start a second run while one is in progress', async () => {
    const service = create();

    await Promise.all([service.tick(), service.tick()]);

    expect(callsService.claimNext).toHaveBeenCalledTimes(1);
  });

  it('keeps working after a failed run', async () => {
    const service = create();
    callsService.claimNext.mockRejectedValueOnce(new Error('db'));

    await expect(service.tick()).resolves.toBeUndefined();
    await service.tick();

    expect(callsService.claimNext).toHaveBeenCalledTimes(2);
  });
});
