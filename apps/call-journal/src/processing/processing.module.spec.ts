import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { OpenAiLlmProvider } from './openai.llm.provider.js';
import {
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { GatewayCompaniesProvider } from './gateway.companies.provider.js';
import {
  createCompanies,
  createLlm,
  createTranscriber,
} from './processing.module.js';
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

describe('createLlm', () => {
  const build = (settings: Partial<Env>) =>
    createLlm({
      get: (name: keyof Env) => settings[name],
    } as unknown as ConfigService<Env, true>);

  it('builds the OpenAI adapter from the key and the model', () => {
    expect(
      build({
        OPENAI_API_KEY: 'sk-fixture-key',
        OPENAI_MODEL: 'fixture-model',
      }),
    ).toBeInstanceOf(OpenAiLlmProvider);
  });

  it.each([
    [{}],
    [{ OPENAI_API_KEY: 'sk-fixture-key' }],
    [{ OPENAI_MODEL: 'fixture-model' }],
  ])(
    'is built without both settings (processing off): %j',
    async (settings) => {
      await expect(build(settings).writeNote('fixture')).rejects.toThrow(
        'llm is not configured',
      );
    },
  );
});

describe('createCompanies', () => {
  const build = (settings: Partial<Env>) =>
    createCompanies({
      get: (name: keyof Env) => settings[name],
    } as unknown as ConfigService<Env, true>);

  it('builds the gateway client from its address and key', () => {
    expect(
      build({
        USPACY_GATEWAY_URL: 'http://gateway.test:3001',
        USPACY_GATEWAY_KEY: 'fixture-key',
      }),
    ).toBeInstanceOf(GatewayCompaniesProvider);
  });

  it('without the gateway but with Whisper the list is empty, no error', async () => {
    await expect(
      build({
        WHISPER_URL: 'http://whisper.example.test:8000',
      }).companiesByPhone('380000000001'),
    ).resolves.toEqual([]);
  });

  it('is built without the settings (processing off), and a call then fails', async () => {
    await expect(build({}).companiesByPhone('380000000001')).rejects.toThrow(
      'gateway is not configured',
    );
  });
});
