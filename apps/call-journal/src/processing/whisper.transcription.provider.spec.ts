import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import {
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import type { RecordingDownloader } from './recording.downloader.js';
import { WhisperTranscriptionProvider } from './whisper.transcription.provider.js';

describe('WhisperTranscriptionProvider', () => {
  let server: Server;
  let url: string;
  let reply = { status: 200, body: '' };
  let received = Buffer.alloc(0);

  const LINK = 'https://api.unitalk.cloud/demo';
  const recordings = { download: vi.fn() };

  const provider = () =>
    new WhisperTranscriptionProvider(
      { get: () => url } as unknown as ConfigService<Env, true>,
      recordings as unknown as RecordingDownloader,
    );

  beforeEach(async () => {
    recordings.download.mockReset().mockResolvedValue(Buffer.from('a'));
    received = Buffer.alloc(0);
    server = createServer((request, response) => {
      request.on('data', (chunk: Buffer) => {
        received = Buffer.concat([received, chunk]);
      });
      request.on('end', () => {
        response.writeHead(reply.status).end(reply.body);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    server.close();
  });

  it('returns the text', async () => {
    reply = { status: 200, body: '{"text":"Тестовий текст","duration":3}' };

    await expect(provider().transcribe(LINK)).resolves.toBe('Тестовий текст');
  });

  it('downloads the recording itself and sends its bytes', async () => {
    reply = { status: 200, body: '{"text":"Тестовий текст"}' };
    recordings.download.mockResolvedValue(Buffer.from('audio bytes'));

    await provider().transcribe(LINK);

    expect(recordings.download).toHaveBeenCalledWith(LINK);
    expect(received.toString()).toBe('audio bytes');
  });

  it('does not call whisper when the recording cannot be downloaded', async () => {
    recordings.download.mockRejectedValue(
      new ProcessingError('recording is empty'),
    );

    await expect(provider().transcribe(LINK)).rejects.toThrow(
      'recording is empty',
    );
    expect(received.length).toBe(0);
  });

  it.each([
    { status: 500, body: '{}' },
    { status: 200, body: 'not json' },
  ])('fails on %o', async (response) => {
    reply = response;

    await expect(provider().transcribe(LINK)).rejects.toThrow(/^whisper:/);
  });

  it('tells apart a service that is not listening', async () => {
    await new Promise((done) => server.close(done));

    await expect(provider().transcribe(LINK)).rejects.toThrow(
      TranscriberUnavailableError,
    );
  });
});
