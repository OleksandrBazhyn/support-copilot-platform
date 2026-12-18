import { Logger } from '@nestjs/common';
import type {
  UspacyClient,
  UspacyHealth,
} from '@support-copilot/uspacy-client';
import { HealthService } from './health.service.js';

const setup = (...answers: UspacyHealth[]) => {
  const health = vi.fn<() => Promise<UspacyHealth>>();
  for (const answer of answers) health.mockResolvedValueOnce(answer);
  const service = new HealthService({ health } as unknown as UspacyClient);
  return { service, health };
};

describe('HealthService', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reports only the status, never the detail', async () => {
    const { service } = setup({
      status: 'unavailable',
      detail: 'uspacy health: status 503',
    });

    await expect(service.check()).resolves.toEqual({ status: 'unavailable' });
  });

  it('asks Uspacy once for calls within 10 seconds, again after that', async () => {
    const { service, health } = setup(
      { status: 'ok' },
      { status: 'unavailable' },
    );

    await service.check();
    vi.advanceTimersByTime(9_999);
    await expect(service.check()).resolves.toEqual({ status: 'ok' });
    expect(health).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await expect(service.check()).resolves.toEqual({ status: 'unavailable' });
    expect(health).toHaveBeenCalledTimes(2);
  });

  it('answers unavailable when the check takes more than 15 seconds', async () => {
    const health = vi.fn(() => new Promise<UspacyHealth>(() => {}));
    const service = new HealthService({ health } as unknown as UspacyClient);

    const report = service.check();
    await vi.advanceTimersByTimeAsync(15_000);

    await expect(report).resolves.toEqual({ status: 'unavailable' });
    expect(warn).toHaveBeenCalledWith(
      'Uspacy is unavailable (no answer in 15000 ms)',
    );
  });

  it('does not start a second request to a Uspacy that is still stalled', async () => {
    const health = vi.fn(() => new Promise<UspacyHealth>(() => {}));
    const service = new HealthService({ health } as unknown as UspacyClient);

    const first = service.check();
    await vi.advanceTimersByTimeAsync(15_000);
    await first;
    const second = service.check();
    await vi.advanceTimersByTimeAsync(15_000);
    await second;

    expect(health).toHaveBeenCalledTimes(1);
  });

  it('waits a minute before asking again after a rejected login', async () => {
    const { service, health } = setup(
      { status: 'auth_failed' },
      { status: 'ok' },
    );

    await service.check();
    vi.advanceTimersByTime(59_999);
    await expect(service.check()).resolves.toEqual({ status: 'auth_failed' });
    expect(health).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await expect(service.check()).resolves.toEqual({ status: 'ok' });
    expect(health).toHaveBeenCalledTimes(2);
  });

  it('lets calls that arrive together share one check', async () => {
    const { service, health } = setup({ status: 'ok' });

    const reports = await Promise.all([
      service.check(),
      service.check(),
      service.check(),
    ]);

    expect(reports).toEqual(Array(3).fill({ status: 'ok' }));
    expect(health).toHaveBeenCalledTimes(1);
  });

  describe('log', () => {
    it('says nothing while Uspacy is fine from the start', async () => {
      const { service } = setup({ status: 'ok' });

      await service.check();

      expect(warn).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });

    it('writes one line when Uspacy fails and one when it is back, not one per check', async () => {
      const down: UspacyHealth = {
        status: 'unavailable',
        detail: 'uspacy health: status 503',
      };
      const { service } = setup(down, down, down, { status: 'ok' });

      for (let i = 0; i < 4; i++) {
        await service.check();
        vi.advanceTimersByTime(10_000);
      }

      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        'Uspacy is unavailable (uspacy health: status 503)',
      );
      expect(log).toHaveBeenCalledExactlyOnceWith('Uspacy is available again');
    });

    it('logs a new cause of the same status, not a repeated one', async () => {
      const { service } = setup(
        { status: 'unavailable', detail: 'uspacy health: status 503' },
        { status: 'unavailable', detail: 'uspacy health: status 503' },
        {
          status: 'unavailable',
          detail: 'uspacy health: timed out after 10000 ms',
        },
      );

      for (let i = 0; i < 3; i++) {
        await service.check();
        vi.advanceTimersByTime(10_000);
      }

      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('logs a change from one failure to another', async () => {
      const { service } = setup(
        { status: 'unavailable' },
        {
          status: 'auth_failed',
          detail: 'uspacy sign_in: not authorized (401)',
        },
      );

      await service.check();
      vi.advanceTimersByTime(10_000);
      await service.check();

      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenLastCalledWith(
        'Uspacy is auth_failed (uspacy sign_in: not authorized (401))',
      );
    });
  });
});
