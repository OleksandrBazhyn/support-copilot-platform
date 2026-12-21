import type { ConfigService } from '@nestjs/config';
import type { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import type { Call } from '../generated/prisma/client.js';
import {
  LlmAuthError,
  LlmUnavailableError,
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
    claimTranscribed: vi.fn(),
    finish: vi.fn(),
    complete: vi.fn(),
    skip: vi.fn(),
    postpone: vi.fn(),
    retryLater: vi.fn(),
  };
  const transcriber = { transcribe: vi.fn() };
  const llm = { writeNote: vi.fn(), analyzeCall: vi.fn() };
  const note = {
    has_content: true,
    call_summary: 'Клієнт питає про ПДВ',
    is_technical: true,
  };
  const summarizing = { ...call, procStatus: 'SUMMARIZING' } as Call;
  const create = () =>
    new ProcessingService(
      callsService as unknown as CallsService,
      {
        get: (key: string) => (key === 'PROCESSING_ENABLED' ? true : ['4550']),
      } as unknown as ConfigService<Env, true>,
      transcriber,
      llm,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    callsService.releaseStale.mockResolvedValue(0);
    callsService.claimNext.mockResolvedValue(call);
    callsService.claimTranscribed.mockResolvedValue(null);
    llm.writeNote.mockResolvedValue(note);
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

  describe('summarizing (TEL-4.2)', () => {
    const claimed = (text: string | null) =>
      callsService.claimTranscribed.mockResolvedValue({
        call: summarizing,
        text,
      });

    it('writes the note of the LLM and finishes the call', async () => {
      claimed('Тестовий текст');

      await create().tick();

      expect(llm.writeNote).toHaveBeenCalledWith('Тестовий текст');
      expect(callsService.finish).toHaveBeenCalledWith(summarizing, note);
    });

    it('keeps has_content = false of the LLM as it is', async () => {
      claimed('Автовідповідач');
      const silent = {
        has_content: false,
        call_summary: '',
        is_technical: false,
      };
      llm.writeNote.mockResolvedValue(silent);

      await create().tick();

      expect(callsService.finish).toHaveBeenCalledWith(summarizing, silent);
    });

    it.each(['', '  \n '])(
      'does not call the LLM for an empty transcript (%j)',
      async (text) => {
        claimed(text);

        await create().tick();

        expect(llm.writeNote).not.toHaveBeenCalled();
        expect(callsService.finish).toHaveBeenCalledWith(summarizing, {
          has_content: false,
          call_summary: '',
          is_technical: false,
        });
      },
    );

    it('takes a transcribed call before a pending one', async () => {
      claimed('Тестовий текст');

      await create().tick();

      expect(callsService.claimNext).not.toHaveBeenCalled();
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    });

    it('transcribes a pending call when nothing is transcribed', async () => {
      await create().tick();

      expect(callsService.claimTranscribed).toHaveBeenCalled();
      expect(transcriber.transcribe).toHaveBeenCalled();
      expect(llm.writeNote).not.toHaveBeenCalled();
    });

    it.each([
      ['unavailable', new LlmUnavailableError('llm unavailable')],
      ['rejecting the key', new LlmAuthError('llm rejected the key')],
    ])('does not count an attempt while the LLM is %s', async (_c, error) => {
      claimed('Тестовий текст');
      llm.writeNote.mockRejectedValue(error);

      await create().tick();

      expect(callsService.postpone).toHaveBeenCalledWith(
        summarizing,
        error.message,
      );
      expect(callsService.retryLater).not.toHaveBeenCalled();
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    });

    it.each([
      [
        'our own error',
        new ProcessingError('invalid answer'),
        'invalid answer',
      ],
      ['a foreign error', new TypeError('may quote the text'), 'TypeError'],
    ])('retries later after %s', async (_c, error, reason) => {
      claimed('Тестовий текст');
      llm.writeNote.mockRejectedValue(error);

      await create().tick();

      expect(callsService.retryLater).toHaveBeenCalledWith(summarizing, reason);
      expect(callsService.postpone).not.toHaveBeenCalled();
      expect(transcriber.transcribe).not.toHaveBeenCalled();
    });

    it('retries later when the transcript is missing', async () => {
      claimed(null);

      await create().tick();

      expect(llm.writeNote).not.toHaveBeenCalled();
      expect(callsService.finish).not.toHaveBeenCalled();
      expect(callsService.retryLater).toHaveBeenCalledWith(
        summarizing,
        'transcript is missing',
      );
    });
  });

  it('leaves calls queued while processing is switched off', async () => {
    const off = new ProcessingService(
      callsService as unknown as CallsService,
      {
        get: (key: string) => (key === 'PROCESSING_ENABLED' ? false : ['4550']),
      } as unknown as ConfigService<Env, true>,
      transcriber,
      llm,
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
