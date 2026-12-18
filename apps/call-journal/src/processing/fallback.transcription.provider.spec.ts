import { Logger } from '@nestjs/common';
import { FallbackTranscriptionProvider } from './fallback.transcription.provider.js';
import {
  ProcessingError,
  TranscriberAuthError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import type { TranscriptionProvider } from './transcription.provider.js';

describe('FallbackTranscriptionProvider', () => {
  const LINK = 'https://api.unitalk.cloud/demo';
  const primary = { transcribe: vi.fn() };
  const whisper = { transcribe: vi.fn() };
  const chain = (withWhisper = true) =>
    new FallbackTranscriptionProvider(
      primary as TranscriptionProvider,
      withWhisper ? (whisper as TranscriptionProvider) : undefined,
    );

  beforeEach(() => {
    primary.transcribe.mockReset();
    whisper.transcribe.mockReset();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('uses Uspacy and leaves Whisper alone when Uspacy works', async () => {
    primary.transcribe.mockResolvedValue('uspacy text');

    await expect(chain().transcribe(LINK)).resolves.toBe('uspacy text');

    expect(primary.transcribe).toHaveBeenCalledWith(LINK);
    expect(whisper.transcribe).not.toHaveBeenCalled();
  });

  it('switches to Whisper when Uspacy is unavailable', async () => {
    primary.transcribe.mockRejectedValue(new TranscriberUnavailableError('x'));
    whisper.transcribe.mockResolvedValue('whisper text');

    await expect(chain().transcribe(LINK)).resolves.toBe('whisper text');

    expect(whisper.transcribe).toHaveBeenCalledWith(LINK);
  });

  it('waits (unavailable) when Uspacy is down and Whisper is off', async () => {
    const outage = new TranscriberUnavailableError('uspacy down');
    primary.transcribe.mockRejectedValue(outage);

    await expect(chain(false).transcribe(LINK)).rejects.toBe(outage);
  });

  it('waits when both are unavailable, with the Whisper error', async () => {
    const down = new TranscriberUnavailableError('whisper down');
    primary.transcribe.mockRejectedValue(new TranscriberUnavailableError('x'));
    whisper.transcribe.mockRejectedValue(down);

    await expect(chain().transcribe(LINK)).rejects.toBe(down);
  });

  it('does not switch on rejected credentials', async () => {
    const auth = new TranscriberAuthError('uspacy sign_in: 401');
    primary.transcribe.mockRejectedValue(auth);

    await expect(chain().transcribe(LINK)).rejects.toBe(auth);

    expect(whisper.transcribe).not.toHaveBeenCalled();
  });

  it('does not switch on a contract error or an unknown one', async () => {
    for (const error of [new ProcessingError('422'), new TypeError('x')]) {
      primary.transcribe.mockRejectedValue(error);

      await expect(chain().transcribe(LINK)).rejects.toBe(error);
    }

    expect(whisper.transcribe).not.toHaveBeenCalled();
  });

  it('passes a plain Whisper failure on as it is (the call spends an attempt)', async () => {
    const failure = new ProcessingError('whisper: HTTP 500');
    primary.transcribe.mockRejectedValue(new TranscriberUnavailableError('x'));
    whisper.transcribe.mockRejectedValue(failure);

    await expect(chain().transcribe(LINK)).rejects.toBe(failure);
  });
});
