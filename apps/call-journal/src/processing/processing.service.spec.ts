import type { ConfigService } from '@nestjs/config';
import type { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import type { Call } from '../generated/prisma/client.js';
import {
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { ProcessingService } from './processing.service.js';

describe('ProcessingService', () => {
  const call = {
    unitalkCallId: '1000000001',
    durationSec: 5,
    rawPayload: { call: { link: 'https://api.unitalk.cloud/demo' } },
  } as unknown as Call;
  const callsService = {
    releaseStale: vi.fn(),
    claimNext: vi.fn(),
    complete: vi.fn(),
    skip: vi.fn(),
    postpone: vi.fn(),
    retryLater: vi.fn(),
  };
  const transcriber = { transcribe: vi.fn() };
  const create = () =>
    new ProcessingService(
      callsService as unknown as CallsService,
      {
        get: (key: string) => (key === 'PROCESSING_ENABLED' ? true : ['4550']),
      } as unknown as ConfigService<Env, true>,
      transcriber,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    callsService.releaseStale.mockResolvedValue(0);
    callsService.claimNext.mockResolvedValue(call);
    transcriber.transcribe.mockResolvedValue('Тестовий текст');
  });

  it('passes the recording link to the provider and stores the text', async () => {
    await create().tick();

    expect(transcriber.transcribe).toHaveBeenCalledWith(
      'https://api.unitalk.cloud/demo',
    );
    expect(callsService.complete).toHaveBeenCalledWith(call, 'Тестовий текст');
  });

  it('stores an empty transcript: the call is transcribed all the same', async () => {
    transcriber.transcribe.mockResolvedValue('');

    await create().tick();

    expect(callsService.complete).toHaveBeenCalledWith(call, '');
    expect(callsService.retryLater).not.toHaveBeenCalled();
  });

  it.each([
    ['another host', { call: { link: 'https://example.com/demo' } }],
    ['no link', { call: {} }],
  ])('does not call the provider with a link of %s', async (_case, payload) => {
    callsService.claimNext.mockResolvedValue(
      Object.assign({}, call, { rawPayload: payload }),
    );

    await create().tick();

    expect(transcriber.transcribe).not.toHaveBeenCalled();
    expect(callsService.retryLater).toHaveBeenCalledTimes(1);
  });

  it('skips a call without a conversation', async () => {
    callsService.claimNext.mockResolvedValue(
      Object.assign({}, call, { durationSec: 0 }),
    );

    await create().tick();

    expect(callsService.skip).toHaveBeenCalled();
    expect(transcriber.transcribe).not.toHaveBeenCalled();
  });

  it('does not count an attempt while the transcriber is unavailable', async () => {
    transcriber.transcribe.mockRejectedValue(
      new TranscriberUnavailableError('whisper unavailable'),
    );

    await create().tick();

    expect(callsService.postpone).toHaveBeenCalled();
    expect(callsService.retryLater).not.toHaveBeenCalled();
  });

  it.each([
    ['our own error', new ProcessingError('recording is empty')],
    ['a foreign error', new TypeError('may quote personal data')],
  ])('retries later after %s', async (_case, error) => {
    transcriber.transcribe.mockRejectedValue(error);

    await create().tick();

    expect(callsService.retryLater).toHaveBeenCalledWith(
      call,
      error instanceof ProcessingError ? 'recording is empty' : 'TypeError',
    );
  });

  it('leaves calls queued while processing is switched off', async () => {
    const off = new ProcessingService(
      callsService as unknown as CallsService,
      {
        get: (key: string) => (key === 'PROCESSING_ENABLED' ? false : ['4550']),
      } as unknown as ConfigService<Env, true>,
      transcriber,
    );

    await off.tick();

    expect(callsService.releaseStale).not.toHaveBeenCalled();
    expect(callsService.claimNext).not.toHaveBeenCalled();
    expect(transcriber.transcribe).not.toHaveBeenCalled();
  });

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
