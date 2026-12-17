import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.validation.js';
import { TranscriberUnavailableError } from './processing.errors.js';
import { WhisperTranscriptionProvider } from './whisper.transcription.provider.js';

describe('WhisperTranscriptionProvider', () => {
  let server: Server;
  let url: string;
  let reply = { status: 200, body: '' };

  const provider = () =>
    new WhisperTranscriptionProvider({
      get: () => url,
    } as unknown as ConfigService<Env, true>);

  beforeEach(async () => {
    server = createServer((request, response) => {
      request.resume().on('end', () => {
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

    await expect(provider().transcribe(Buffer.from('a'))).resolves.toBe(
      'Тестовий текст',
    );
  });

  it.each([
    { status: 500, body: '{}' },
    { status: 200, body: 'not json' },
  ])('fails on %o', async (response) => {
    reply = response;

    await expect(provider().transcribe(Buffer.from('a'))).rejects.toThrow(
      /^whisper:/,
    );
  });

  it('tells apart a service that is not listening', async () => {
    await new Promise((done) => server.close(done));

    await expect(provider().transcribe(Buffer.from('a'))).rejects.toThrow(
      TranscriberUnavailableError,
    );
  });
});
