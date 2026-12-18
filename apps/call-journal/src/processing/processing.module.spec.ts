import type { ConfigService } from '@nestjs/config';
import {
  UspacyUnavailableError,
  type UspacyClient,
} from '@support-copilot/uspacy-client';
import type { Env } from '../config/env.validation.js';
import {
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { createTranscriber } from './processing.module.js';
import type { RecordingDownloader } from './recording.downloader.js';

// the wiring only: each provider has its own spec
describe('createTranscriber', () => {
  const LINK = 'https://api.unitalk.cloud/demo';
  const uspacy = { call: vi.fn() };
  const recordings = { download: vi.fn() };

  const build = (whisperUrl: string | undefined) =>
    createTranscriber(
      uspacy as unknown as UspacyClient,
      { get: () => whisperUrl } as unknown as ConfigService<Env, true>,
      recordings as unknown as RecordingDownloader,
    );

  beforeEach(() => {
    uspacy.call
      .mockReset()
      .mockRejectedValue(
        new UspacyUnavailableError('transcribe', 'status 502'),
      );
    // Whisper starts by downloading the recording: that is how a test sees it
    recordings.download
      .mockReset()
      .mockRejectedValue(new ProcessingError('recording is empty'));
  });

  it('without WHISPER_URL Uspacy is the only transcriber: the call waits', async () => {
    await expect(build(undefined).transcribe(LINK)).rejects.toBeInstanceOf(
      TranscriberUnavailableError,
    );

    expect(recordings.download).not.toHaveBeenCalled();
  });

  it('with WHISPER_URL Whisper takes over when Uspacy is unavailable', async () => {
    await expect(
      build('http://whisper.example.test:8000').transcribe(LINK),
    ).rejects.toThrow('recording is empty');

    expect(recordings.download).toHaveBeenCalledWith(LINK);
  });
});
