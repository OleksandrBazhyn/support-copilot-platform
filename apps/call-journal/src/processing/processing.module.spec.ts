import type { ConfigService } from '@nestjs/config';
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
  const KEY = 'k'.repeat(32);
  const recordings = { download: vi.fn() };

  const build = (settings: Partial<Env>) =>
    createTranscriber(
      {
        get: (name: keyof Env) => settings[name],
      } as unknown as ConfigService<Env, true>,
      recordings as unknown as RecordingDownloader,
    );

  // 127.0.0.1:9 (discard): nothing listens there, so the gateway is unreachable
  const gateway = {
    USPACY_GATEWAY_URL: 'http://127.0.0.1:9',
    USPACY_GATEWAY_KEY: KEY,
  };

  beforeEach(() => {
    // Whisper starts by downloading the recording: that is how a test sees it
    recordings.download
      .mockReset()
      .mockRejectedValue(new ProcessingError('recording is empty'));
  });

  it('without WHISPER_URL the gateway is the only transcriber: the call waits', async () => {
    await expect(build(gateway).transcribe(LINK)).rejects.toBeInstanceOf(
      TranscriberUnavailableError,
    );

    expect(recordings.download).not.toHaveBeenCalled();
  });

  it('with WHISPER_URL Whisper takes over when the gateway is unavailable', async () => {
    await expect(
      build({
        ...gateway,
        WHISPER_URL: 'http://whisper.example.test:8000',
      }).transcribe(LINK),
    ).rejects.toThrow('recording is empty');

    expect(recordings.download).toHaveBeenCalledWith(LINK);
  });

  it('is built without the gateway settings (processing off), and a call then fails', async () => {
    await expect(build({}).transcribe(LINK)).rejects.toThrow(
      'gateway is not configured',
    );
  });
});
