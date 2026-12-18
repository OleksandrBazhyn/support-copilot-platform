import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { UspacyClient } from './client.js';
import { defineEndpoint } from './endpoint.js';
import {
  UspacyAuthError,
  UspacyContractError,
  UspacyUnavailableError,
} from './errors.js';

const transcribe = defineEndpoint({
  name: 'transcribe',
  method: 'POST',
  path: '/transcribe',
  body: z.object({ audio_url: z.string() }),
  response: z.object({ transcript: z.string(), seconds: z.number() }),
});

const SECRET_URL = 'https://recordings.example/secret-recording.mp3';
const SECRET_REPLY = 'secret-reply-value';

describe('UspacyClient.call', () => {
  let server: Server;
  let baseUrl: string;
  let reply: { status: number; body: string };
  let received: { method?: string; url?: string; body: string };

  const client = () => new UspacyClient({ baseUrl });
  const call = () => client().call(transcribe, { audio_url: SECRET_URL });

  beforeEach(async () => {
    reply = { status: 200, body: '{"transcript":"текст","seconds":3}' };
    received = { body: '' };
    server = createServer((request, response) => {
      received = { method: request.method, url: request.url, body: '' };
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (received.body += chunk));
      request.on('end', () => {
        response.writeHead(reply.status).end(reply.body);
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    server.close();
  });

  it('sends the body and returns the parsed response', async () => {
    await expect(call()).resolves.toEqual({ transcript: 'текст', seconds: 3 });

    expect(received.method).toBe('POST');
    expect(received.url).toBe('/transcribe');
    expect(JSON.parse(received.body)).toEqual({ audio_url: SECRET_URL });
  });

  it('ignores a trailing slash in the base URL', async () => {
    baseUrl += '/';

    await expect(call()).resolves.toBeDefined();
    expect(received.url).toBe('/transcribe');
  });

  it.each([500, 502, 429])(
    'maps %i to UspacyUnavailableError',
    async (status) => {
      reply = { status, body: SECRET_REPLY };

      await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
    },
  );

  it('maps a network failure to UspacyUnavailableError', async () => {
    await new Promise((done) => server.close(done));

    await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
  });

  it.each([401, 403])('maps %i to UspacyAuthError', async (status) => {
    reply = { status, body: SECRET_REPLY };

    await expect(call()).rejects.toBeInstanceOf(UspacyAuthError);
  });

  it.each([400, 404, 422])(
    'maps %i to UspacyContractError with the status',
    async (status) => {
      reply = { status, body: SECRET_REPLY };

      await expect(call()).rejects.toMatchObject({
        name: 'UspacyContractError',
        status,
      });
    },
  );

  it('reports the fields of a response that breaks the schema, not the values', async () => {
    reply = {
      status: 200,
      body: `{"transcript":"ok","seconds":"${SECRET_REPLY}"}`,
    };

    const error = await call().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UspacyContractError);
    expect((error as Error).message).toContain('seconds');
    expect((error as Error).message).not.toContain(SECRET_REPLY);
  });

  it('fails with UspacyContractError when the response is not JSON', async () => {
    reply = { status: 200, body: 'not json' };

    await expect(call()).rejects.toBeInstanceOf(UspacyContractError);
  });

  it('rejects a body that breaks the schema without sending the request', async () => {
    const bad = { audio_url: 42 } as unknown as { audio_url: string };

    await expect(client().call(transcribe, bad)).rejects.toThrow(/audio_url/);
    expect(received.method).toBeUndefined();
  });

  it('keeps the request URL and the response out of every error', async () => {
    const failures = [
      { status: 500, body: SECRET_REPLY },
      { status: 401, body: SECRET_REPLY },
      { status: 404, body: SECRET_REPLY },
      { status: 200, body: `{"seconds":"${SECRET_REPLY}"}` },
    ];

    for (const failure of failures) {
      reply = failure;
      const error = (await call().catch((e: unknown) => e)) as Error;
      const text = `${error.name} ${error.message} ${error.stack}`;

      expect(text).not.toContain(SECRET_URL);
      expect(text).not.toContain(SECRET_REPLY);
    }
  });
});
