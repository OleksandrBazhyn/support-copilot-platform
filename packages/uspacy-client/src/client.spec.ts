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
import { MemoryTokenStore, type TokenStore } from './token-store.js';
import { TRANSCRIBE_TIMEOUT_MS, transcribeEndpoint } from './transcribe.js';

const transcribe = defineEndpoint({
  name: 'transcribe',
  method: 'POST',
  path: '/transcribe',
  body: z.object({ audio_url: z.string() }),
  response: z.object({ transcript: z.string(), seconds: z.number() }),
});

const SIGN_IN = '/auth/v1/auth/sign_in';
const REFRESH = '/auth/v1/auth/refresh_token';
const TRANSCRIBE = '/transcribe';

const SECRET_URL = 'https://recordings.example/secret-recording.mp3';
const SECRET_REPLY = 'secret-reply-value';
const EMAIL = 'support@example.test';
const PASSWORD = 'fixture-password';
const HOUR = 3600;

interface Reply {
  status: number;
  body: string;
  /** Wait before answering. */
  delayMs?: number;
  /** Send the headers at once, and wait with the body only. */
  delayBodyOnly?: boolean;
  /** Promise more bytes than are sent, then drop the connection. */
  cutShort?: boolean;
}
interface Received {
  method?: string;
  url?: string;
  authorization?: string;
  body: string;
}
/** A fixed reply, or one that depends on the request. */
type Rule = Reply | ((request: Received) => Reply);

// session(1) hands out `jwt-1` and `refresh-1`
const session = (n: number, expireInSeconds = HOUR): Reply => ({
  status: 200,
  body: JSON.stringify({
    jwt: `jwt-${n}`,
    refreshToken: `refresh-${n}`,
    expireInSeconds,
  }),
});

describe('UspacyClient', () => {
  let server: Server;
  let baseUrl: string;
  let replies: Record<string, Rule>;
  let requests: Received[];
  let clock: number;

  const client = (tokenStore?: TokenStore, timeoutMs?: number) =>
    new UspacyClient({
      baseUrl,
      email: EMAIL,
      password: PASSWORD,
      tokenStore,
      timeoutMs,
      now: () => clock,
    });
  const call = (uspacy = client()) =>
    uspacy.call(transcribe, { audio_url: SECRET_URL });
  const to = (path: string) => requests.filter((r) => r.url === path);

  beforeEach(async () => {
    clock = 1_000_000;
    replies = {
      [SIGN_IN]: session(1),
      [REFRESH]: session(2),
      [TRANSCRIBE]: {
        status: 200,
        body: '{"transcript":"текст","seconds":3}',
      },
    };
    requests = [];
    server = createServer((request, response) => {
      const received: Received = {
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body: '',
      };
      requests.push(received);
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (received.body += chunk));
      request.on('end', () => {
        const rule = replies[request.url ?? ''];
        const reply =
          typeof rule === 'function'
            ? rule(received)
            : (rule ?? { status: 404, body: '' });
        if (reply.cutShort) {
          response.writeHead(reply.status, {
            'content-length': reply.body.length + 100,
          });
          response.write(reply.body);
          setTimeout(() => response.destroy(), reply.delayMs);
        } else if (reply.delayBodyOnly) {
          response.writeHead(reply.status).flushHeaders();
          setTimeout(() => response.end(reply.body), reply.delayMs);
        } else {
          setTimeout(
            () => response.writeHead(reply.status).end(reply.body),
            reply.delayMs ?? 0,
          );
        }
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    server.close();
  });

  describe('call', () => {
    it('sends the body and returns the parsed response', async () => {
      await expect(call()).resolves.toEqual({
        transcript: 'текст',
        seconds: 3,
      });

      const sent = to(TRANSCRIBE)[0];
      expect(sent.method).toBe('POST');
      expect(JSON.parse(sent.body)).toEqual({ audio_url: SECRET_URL });
    });

    it('ignores a trailing slash in the base URL', async () => {
      baseUrl += '/';

      await expect(call()).resolves.toBeDefined();
      expect(to(TRANSCRIBE)).toHaveLength(1);
    });

    it.each([500, 502, 429])(
      'maps %i to UspacyUnavailableError',
      async (status) => {
        replies[TRANSCRIBE] = { status, body: SECRET_REPLY };

        await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
      },
    );

    it('maps a network failure to UspacyUnavailableError', async () => {
      await new Promise((done) => server.close(done));

      await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
    });

    it.each([401, 403])('maps %i to UspacyAuthError', async (status) => {
      replies[TRANSCRIBE] = { status, body: SECRET_REPLY };

      await expect(call()).rejects.toBeInstanceOf(UspacyAuthError);
    });

    it.each([400, 404, 422])(
      'maps %i to UspacyContractError with the status',
      async (status) => {
        replies[TRANSCRIBE] = { status, body: SECRET_REPLY };

        await expect(call()).rejects.toMatchObject({
          name: 'UspacyContractError',
          status,
        });
      },
    );

    it('reports the fields of a response that breaks the schema, not the values', async () => {
      replies[TRANSCRIBE] = {
        status: 200,
        body: `{"transcript":"ok","seconds":"${SECRET_REPLY}"}`,
      };

      const error = await call().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UspacyContractError);
      expect((error as Error).message).toContain('seconds');
      expect((error as Error).message).not.toContain(SECRET_REPLY);
    });

    it('treats a redirect as a broken contract and does not follow it', async () => {
      replies[TRANSCRIBE] = { status: 302, body: '' };

      await expect(call()).rejects.toMatchObject({
        name: 'UspacyContractError',
        status: 302,
      });
    });

    it('turns an unsupported protocol into UspacyUnavailableError', async () => {
      baseUrl = 'ftp://127.0.0.1';

      await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
    });

    it('turns a response cut short into UspacyUnavailableError', async () => {
      replies[TRANSCRIBE] = {
        status: 200,
        body: '{"transcript":',
        delayMs: 10,
        cutShort: true,
      };

      await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
    });

    it('refuses a response that is far too large', async () => {
      replies[TRANSCRIBE] = {
        status: 200,
        body: `{"transcript":"${'x'.repeat(11 * 1024 * 1024)}","seconds":1}`,
      };

      await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
    });

    it('fails with UspacyContractError when the response is not JSON', async () => {
      replies[TRANSCRIBE] = { status: 200, body: 'not json' };

      await expect(call()).rejects.toBeInstanceOf(UspacyContractError);
    });

    it('rejects a body that breaks the schema without sending anything', async () => {
      const bad = { audio_url: 42 } as unknown as { audio_url: string };

      await expect(client().call(transcribe, bad)).rejects.toThrow(/audio_url/);
      expect(requests).toHaveLength(0);
    });

    it('keeps the request body, the response and the secrets out of every error', async () => {
      const failures = [
        { status: 500, body: SECRET_REPLY },
        { status: 401, body: SECRET_REPLY },
        { status: 404, body: SECRET_REPLY },
        { status: 200, body: `{"seconds":"${SECRET_REPLY}"}` },
      ];

      for (const failure of failures) {
        replies[TRANSCRIBE] = failure;
        const error = (await call().catch((e: unknown) => e)) as Error;
        const text = `${error.name} ${error.message} ${error.stack}`;

        expect(text).not.toContain(SECRET_URL);
        expect(text).not.toContain(SECRET_REPLY);
        expect(text).not.toContain('jwt-1');
        expect(text).not.toContain('refresh-1');
        expect(text).not.toContain(PASSWORD);
      }
    });
  });

  describe('transcribeEndpoint', () => {
    const PATH = '/ai-backend/v1/transcribe/';
    const HTML = '<p><b>Алло</b>, фікстура.</p> <p>Другий рядок.</p>';

    it('posts the recording URL and returns the text untouched', async () => {
      replies[PATH] = {
        status: 200,
        body: JSON.stringify({ transcript: HTML }),
      };

      await expect(
        client().call(transcribeEndpoint, { audio_url: SECRET_URL }),
      ).resolves.toEqual({ transcript: HTML });

      const sent = to(PATH)[0];
      expect(sent.method).toBe('POST');
      expect(sent.authorization).toBe('Bearer jwt-1');
      expect(JSON.parse(sent.body)).toEqual({ audio_url: SECRET_URL });
    });

    it('keeps an empty transcript', async () => {
      replies[PATH] = { status: 200, body: '{"transcript":""}' };

      await expect(
        client().call(transcribeEndpoint, { audio_url: SECRET_URL }),
      ).resolves.toEqual({ transcript: '' });
    });

    it('fails with UspacyContractError when the transcript is missing', async () => {
      replies[PATH] = { status: 200, body: '{"text":"x"}' };

      await expect(
        client().call(transcribeEndpoint, { audio_url: SECRET_URL }),
      ).rejects.toBeInstanceOf(UspacyContractError);
    });

    it('waits 12 minutes, well past the 300 s that `fetch` would allow', () => {
      expect(TRANSCRIBE_TIMEOUT_MS).toBe(720_000);
      expect(transcribeEndpoint.timeoutMs).toBe(TRANSCRIBE_TIMEOUT_MS);
    });

    it('ends a slow transcription with UspacyUnavailableError', async () => {
      replies[PATH] = { status: 200, body: '{"transcript":"x"}', delayMs: 300 };
      const slow = { ...transcribeEndpoint, timeoutMs: 50 };

      await expect(
        client().call(slow, { audio_url: SECRET_URL }),
      ).rejects.toBeInstanceOf(UspacyUnavailableError);
    });
  });

  describe('health', () => {
    const FIELD_TYPES = '/crm/v1/field_types';
    const okReply = { status: 200, body: '{"data":[]}' };

    beforeEach(() => {
      replies[FIELD_TYPES] = okReply;
    });

    it('is ok when Uspacy answers an authorized request', async () => {
      await expect(client().health()).resolves.toEqual({ status: 'ok' });

      expect(to(FIELD_TYPES)[0].method).toBe('GET');
      expect(to(FIELD_TYPES)[0].authorization).toBe('Bearer jwt-1');
    });

    it('asks Uspacy every time, even with a live token', async () => {
      const uspacy = client();
      await uspacy.health();
      await uspacy.health();

      expect(to(FIELD_TYPES)).toHaveLength(2);
      expect(to(SIGN_IN)).toHaveLength(1);
    });

    it.each([500, 503, 429])('is unavailable on %i', async (status) => {
      replies[FIELD_TYPES] = { status, body: '' };

      await expect(client().health()).resolves.toMatchObject({
        status: 'unavailable',
      });
    });

    it('is unavailable when nothing listens', async () => {
      await new Promise((done) => server.close(done));

      await expect(client().health()).resolves.toMatchObject({
        status: 'unavailable',
      });
    });

    it('is unavailable when the sign-in is down', async () => {
      replies[SIGN_IN] = { status: 503, body: '' };

      await expect(client().health()).resolves.toMatchObject({
        status: 'unavailable',
      });
    });

    it('is unavailable when the answer is not JSON', async () => {
      replies[FIELD_TYPES] = { status: 200, body: 'not json' };

      await expect(client().health()).resolves.toMatchObject({
        status: 'unavailable',
      });
    });

    it('is auth_failed when the sign-in is refused', async () => {
      replies[SIGN_IN] = { status: 401, body: '' };

      await expect(client().health()).resolves.toMatchObject({
        status: 'auth_failed',
      });
    });

    it('is auth_failed when a renewed token is refused too', async () => {
      replies[FIELD_TYPES] = { status: 401, body: '' };

      await expect(client().health()).resolves.toMatchObject({
        status: 'auth_failed',
      });
      expect(to(FIELD_TYPES)).toHaveLength(2);
    });

    it('does not throw when the token store breaks', async () => {
      const broken: TokenStore = {
        get: () => Promise.reject(new Error(`store broke: ${PASSWORD}`)),
        set: () => Promise.resolve(),
      };

      const result = await client(broken).health();

      expect(result).toEqual({
        status: 'unavailable',
        detail: 'unexpected error',
      });
    });

    it('never puts a token, the password or a response body in the result', async () => {
      const results = [
        await client().health(),
        await (async () => {
          replies[FIELD_TYPES] = { status: 401, body: SECRET_REPLY };
          return client().health();
        })(),
        await (async () => {
          replies[FIELD_TYPES] = { status: 500, body: SECRET_REPLY };
          return client().health();
        })(),
      ];

      const text = JSON.stringify(results);
      for (const secret of ['jwt-', 'refresh-', PASSWORD, SECRET_REPLY]) {
        expect(text).not.toContain(secret);
      }
    });
  });

  describe('timeout', () => {
    const slowReply = (extra: Partial<Reply>): Reply => ({
      status: 200,
      body: '{"transcript":"текст","seconds":3}',
      delayMs: 300,
      ...extra,
    });

    it('turns a silent server into UspacyUnavailableError', async () => {
      replies[TRANSCRIBE] = slowReply({});

      const error = await call(client(undefined, 50)).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UspacyUnavailableError);
      expect((error as Error).message).toContain('timed out after 50 ms');
    });

    it('also cuts a body that never finishes', async () => {
      replies[TRANSCRIBE] = slowReply({ delayBodyOnly: true });

      await expect(call(client(undefined, 50))).rejects.toBeInstanceOf(
        UspacyUnavailableError,
      );
    });

    it('lets the endpoint set its own limit', async () => {
      replies[TRANSCRIBE] = slowReply({ delayMs: 150 });
      const patient = { ...transcribe, timeoutMs: 2000 };
      const impatient = { ...transcribe, timeoutMs: 50 };

      await expect(
        client(undefined, 50).call(patient, { audio_url: SECRET_URL }),
      ).resolves.toBeDefined();
      await expect(
        client(undefined, 2000).call(impatient, { audio_url: SECRET_URL }),
      ).rejects.toBeInstanceOf(UspacyUnavailableError);
    });

    it('limits the sign-in as well', async () => {
      replies[SIGN_IN] = { ...session(1), delayMs: 300 };

      await expect(call(client(undefined, 50))).rejects.toBeInstanceOf(
        UspacyUnavailableError,
      );
      expect(to(TRANSCRIBE)).toHaveLength(0);
    });
  });

  describe('token', () => {
    it('signs in on the first call and sends the token as Bearer', async () => {
      await call();

      expect(JSON.parse(to(SIGN_IN)[0].body)).toEqual({
        email: EMAIL,
        password: PASSWORD,
      });
      expect(to(SIGN_IN)[0].authorization).toBeUndefined();
      expect(to(TRANSCRIBE)[0].authorization).toBe('Bearer jwt-1');
    });

    it('reuses the token until it is close to its end', async () => {
      const uspacy = client();
      await call(uspacy);

      clock += (HOUR - 61) * 1000;
      await call(uspacy);

      expect(to(SIGN_IN)).toHaveLength(1);
      expect(to(REFRESH)).toHaveLength(0);
      expect(to(TRANSCRIBE)[1].authorization).toBe('Bearer jwt-1');
    });

    it('refreshes 60 seconds before the end, with the refresh token', async () => {
      const uspacy = client();
      await call(uspacy);

      clock += (HOUR - 60) * 1000;
      await call(uspacy);

      expect(to(SIGN_IN)).toHaveLength(1);
      expect(to(REFRESH)).toHaveLength(1);
      expect(to(REFRESH)[0].authorization).toBe('Bearer refresh-1');
      expect(to(TRANSCRIBE)[1].authorization).toBe('Bearer jwt-2');
    });

    it('keeps the refreshed token for the next calls', async () => {
      const uspacy = client();
      await call(uspacy);
      clock += HOUR * 1000;
      await call(uspacy);
      await call(uspacy);

      expect(to(REFRESH)).toHaveLength(1);
    });

    it.each([401, 500])(
      'signs in again when the refresh answers %i',
      async (status) => {
        replies[REFRESH] = { status, body: SECRET_REPLY };
        const uspacy = client();
        await call(uspacy);
        replies[SIGN_IN] = session(3);

        clock += HOUR * 1000;
        await call(uspacy);

        expect(to(REFRESH)).toHaveLength(1);
        expect(to(SIGN_IN)).toHaveLength(2);
        expect(to(TRANSCRIBE)[1].authorization).toBe('Bearer jwt-3');
      },
    );

    it('signs in again when the refresh answers with a body that breaks the schema', async () => {
      replies[REFRESH] = { status: 200, body: '{"jwt":"jwt-2"}' };
      const uspacy = client();
      await call(uspacy);
      replies[SIGN_IN] = session(3);

      clock += HOUR * 1000;
      await call(uspacy);

      expect(to(REFRESH)).toHaveLength(1);
      expect(to(SIGN_IN)).toHaveLength(2);
      expect(to(TRANSCRIBE)[1].authorization).toBe('Bearer jwt-3');
    });

    it('signs in once for concurrent first calls', async () => {
      const uspacy = client();

      await Promise.all([1, 2, 3, 4, 5].map(() => call(uspacy)));

      expect(to(SIGN_IN)).toHaveLength(1);
      expect(to(TRANSCRIBE)).toHaveLength(5);
    });

    it('refreshes once for concurrent calls', async () => {
      const uspacy = client();
      await call(uspacy);
      clock += HOUR * 1000;

      await Promise.all([1, 2, 3, 4, 5].map(() => call(uspacy)));

      expect(to(REFRESH)).toHaveLength(1);
      expect(to(SIGN_IN)).toHaveLength(1);
      expect(
        to(TRANSCRIBE)
          .slice(1)
          .every((r) => r.authorization === 'Bearer jwt-2'),
      ).toBe(true);
    });

    it('fails with UspacyAuthError when the sign-in is refused', async () => {
      replies[SIGN_IN] = { status: 401, body: SECRET_REPLY };

      await expect(call()).rejects.toBeInstanceOf(UspacyAuthError);
      expect(to(SIGN_IN)).toHaveLength(1);
      expect(to(TRANSCRIBE)).toHaveLength(0);
    });

    it('fails with UspacyUnavailableError when the sign-in is down', async () => {
      replies[SIGN_IN] = { status: 503, body: '' };

      await expect(call()).rejects.toBeInstanceOf(UspacyUnavailableError);
    });

    it('does not keep a token from a failed sign-in', async () => {
      replies[SIGN_IN] = { status: 503, body: '' };
      const uspacy = client();
      await call(uspacy).catch(() => undefined);
      replies[SIGN_IN] = session(1);

      await expect(call(uspacy)).resolves.toBeDefined();
      expect(to(SIGN_IN)).toHaveLength(2);
    });

    it('uses a token that is already in the store', async () => {
      const store = new MemoryTokenStore();
      await store.set({
        token: 'stored',
        refreshToken: 'stored-refresh',
        expiresAt: clock + HOUR * 1000,
      });

      await call(client(store));

      expect(to(SIGN_IN)).toHaveLength(0);
      expect(to(TRANSCRIBE)[0].authorization).toBe('Bearer stored');
    });

    it('writes the new token to the store', async () => {
      const store = new MemoryTokenStore();

      await call(client(store));

      await expect(store.get()).resolves.toEqual({
        token: 'jwt-1',
        refreshToken: 'refresh-1',
        expiresAt: clock + HOUR * 1000,
      });
    });
  });

  describe('401 on the endpoint', () => {
    const rejectJwt1 = (request: Received): Reply =>
      request.authorization === 'Bearer jwt-1'
        ? { status: 401, body: '' }
        : { status: 200, body: '{"transcript":"текст","seconds":3}' };

    it('renews the token and repeats the request once', async () => {
      replies[TRANSCRIBE] = rejectJwt1;

      await expect(call()).resolves.toMatchObject({ transcript: 'текст' });

      expect(to(REFRESH)).toHaveLength(1);
      expect(to(REFRESH)[0].authorization).toBe('Bearer refresh-1');
      expect(to(TRANSCRIBE).map((r) => r.authorization)).toEqual([
        'Bearer jwt-1',
        'Bearer jwt-2',
      ]);
    });

    it('fails with UspacyAuthError after a second 401, without a loop', async () => {
      replies[TRANSCRIBE] = { status: 401, body: '' };

      await expect(call()).rejects.toBeInstanceOf(UspacyAuthError);

      expect(to(TRANSCRIBE)).toHaveLength(2);
      expect(to(REFRESH)).toHaveLength(1);
    });

    it('does not repeat on 403', async () => {
      replies[TRANSCRIBE] = { status: 403, body: '' };

      await expect(call()).rejects.toBeInstanceOf(UspacyAuthError);

      expect(to(TRANSCRIBE)).toHaveLength(1);
      expect(to(REFRESH)).toHaveLength(0);
    });

    it('renews once when several concurrent calls are rejected', async () => {
      const uspacy = client();
      await call(uspacy);
      replies[TRANSCRIBE] = rejectJwt1;

      await Promise.all([1, 2, 3, 4, 5].map(() => call(uspacy)));

      expect(to(REFRESH)).toHaveLength(1);
      expect(to(SIGN_IN)).toHaveLength(1);
    });
  });
});
