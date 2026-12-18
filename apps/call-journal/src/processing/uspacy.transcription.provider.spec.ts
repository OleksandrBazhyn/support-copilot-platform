import { Logger } from '@nestjs/common';
import type { MockInstance } from 'vitest';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
  transcribeEndpoint,
  type UspacyClient,
} from '@support-copilot/uspacy-client';
import {
  ProcessingError,
  TranscriberAuthError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { UspacyTranscriptionProvider } from './uspacy.transcription.provider.js';

describe('UspacyTranscriptionProvider', () => {
  const LINK = 'https://api.unitalk.cloud/secret-recording';
  const uspacy = { call: vi.fn() };
  const provider = () =>
    new UspacyTranscriptionProvider(uspacy as unknown as UspacyClient);
  const fail = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected a rejection');
      },
      (error: unknown) => error as Error,
    );

  let warn: MockInstance;

  beforeEach(() => {
    uspacy.call.mockReset();
    warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('sends the link to Uspacy and returns the text untouched', async () => {
    const html = '<p><b>Фікстура</b></p>';
    uspacy.call.mockResolvedValue({ transcript: html });

    await expect(provider().transcribe(LINK)).resolves.toBe(html);

    expect(uspacy.call).toHaveBeenCalledWith(transcribeEndpoint, {
      audio_url: LINK,
    });
  });

  it('returns an empty transcript: it is a result too', async () => {
    uspacy.call.mockResolvedValue({ transcript: '' });

    await expect(provider().transcribe(LINK)).resolves.toBe('');
  });

  it('maps an unreachable Uspacy to TranscriberUnavailableError', async () => {
    uspacy.call.mockRejectedValue(
      new UspacyUnavailableError('transcribe', 'status 502'),
    );

    const error = await fail(provider().transcribe(LINK));

    expect(error).toBeInstanceOf(TranscriberUnavailableError);
    expect(error).not.toBeInstanceOf(TranscriberAuthError);
    expect(error.message).toBe('uspacy transcribe: status 502');
  });

  it('waits on rejected credentials and warns about the settings', async () => {
    uspacy.call.mockRejectedValue(new UspacyAuthError('sign_in', 401));

    const error = await fail(provider().transcribe(LINK));

    expect(error).toBeInstanceOf(TranscriberAuthError);
    expect(error).toBeInstanceOf(TranscriberUnavailableError);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('USPACY_PASSWORD'),
    );
  });

  it('maps a broken contract to a plain ProcessingError', async () => {
    uspacy.call.mockRejectedValue(
      new UspacyContractError('transcribe', 'status 422', 422),
    );

    const error = await fail(provider().transcribe(LINK));

    expect(error).toBeInstanceOf(ProcessingError);
    expect(error).not.toBeInstanceOf(TranscriberUnavailableError);
    expect(error.message).toBe('uspacy transcribe: status 422');
  });

  it('hides the text of an error it does not know', async () => {
    uspacy.call.mockRejectedValue(new TypeError(`quotes ${LINK}`));

    const error = await fail(provider().transcribe(LINK));

    expect(error).toBeInstanceOf(ProcessingError);
    expect(error.message).toBe('uspacy: unexpected error');
  });

  it('keeps the link out of every error it raises', async () => {
    const causes = [
      new UspacyUnavailableError('transcribe', 'timed out after 720000 ms'),
      new UspacyAuthError('transcribe', 401),
      new UspacyContractError('transcribe', 'response is not JSON'),
      new Error(LINK),
    ];

    for (const cause of causes) {
      uspacy.call.mockRejectedValue(cause);
      const error = await fail(provider().transcribe(LINK));
      expect(`${error.name} ${error.message}`).not.toContain(
        'secret-recording',
      );
    }
  });

  it('fails clearly when Uspacy is not configured', async () => {
    const error = await fail(
      new UspacyTranscriptionProvider(undefined).transcribe(LINK),
    );

    expect(error).toBeInstanceOf(ProcessingError);
    expect(error.message).toBe('uspacy is not configured');
  });
});
