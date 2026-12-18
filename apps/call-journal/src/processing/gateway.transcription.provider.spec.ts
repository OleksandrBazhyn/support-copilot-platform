import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { GatewayTranscriptionProvider } from './gateway.transcription.provider.js';
import {
  ProcessingError,
  TranscriberAuthError,
  TranscriberUnavailableError,
} from './processing.errors.js';

// fixtures: not a real key, not a real recording
const KEY = 'fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp';
const LINK = 'https://audio.example.test/records/fixture-1.mp3?sig=fixture-sig';
const TRANSCRIPT = '<p>fixture <b>text</b></p>';

interface Received {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}

describe('GatewayTranscriptionProvider', () => {
  let server: Server;
  let url: string;
  let received: Received[];
  let answer: (response: ServerResponse) => void;

  const provider = (overrides = {}) =>
    new GatewayTranscriptionProvider({ url, key: KEY, ...overrides });
  const reply =
    (status: number, body: string) =>
    (response: ServerResponse): void => {
      response.writeHead(status).end(body);
    };
  const failureOf = async (call: Promise<unknown>) => {
    try {
      await call;
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected the call to fail');
  };

  beforeEach(async () => {
    received = [];
    answer = reply(200, JSON.stringify({ transcript: TRANSCRIPT }));
    server = createServer((request, response) => {
      const item: Received = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: '',
      };
      received.push(item);
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (item.body += chunk));
      request.on('end', () => answer(response));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });

  it('sends the link with the key and returns the text as it came', async () => {
    await expect(provider().transcribe(LINK)).resolves.toBe(TRANSCRIPT);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: 'POST', url: '/transcribe' });
    expect(received[0]!.headers['x-api-key']).toBe(KEY);
    expect(received[0]!.headers['content-type']).toBe('application/json');
    expect(JSON.parse(received[0]!.body)).toEqual({ audio_url: LINK });
  });

  it('returns an empty transcript: it is a result too', async () => {
    answer = reply(200, JSON.stringify({ transcript: '' }));

    await expect(provider().transcribe(LINK)).resolves.toBe('');
  });

  describe('answers that mean "wait" or "wrong key"', () => {
    it.each([
      ['503 uspacy_unavailable', 503, { error: 'uspacy_unavailable' }],
      ['503 without a known code', 503, 'not json at all'],
      [
        '502 from a proxy in front of the gateway',
        502,
        '<html>Bad Gateway</html>',
      ],
      ['504 from a proxy in front of the gateway', 504, ''],
    ])(
      'treats %s as unavailable, so Whisper may take over',
      async (_, status, body) => {
        answer = reply(
          status,
          typeof body === 'string' ? body : JSON.stringify(body),
        );

        const error = await failureOf(provider().transcribe(LINK));

        expect(error).toBeInstanceOf(TranscriberUnavailableError);
        expect(error).not.toBeInstanceOf(TranscriberAuthError);
      },
    );

    it.each([
      ['401 unauthorized: our key is rejected', 401, { error: 'unauthorized' }],
      ['401 without a body', 401, ''],
      [
        '400 invalid_audio_url: the lists of hosts differ',
        400,
        { error: 'invalid_audio_url' },
      ],
      [
        '502 uspacy_auth: the gateway login is rejected',
        502,
        { error: 'uspacy_auth' },
      ],
    ])(
      'treats %s as an auth error, so Whisper does not take over',
      async (_, status, body) => {
        answer = reply(status, JSON.stringify(body));

        await expect(provider().transcribe(LINK)).rejects.toBeInstanceOf(
          TranscriberAuthError,
        );
      },
    );
  });

  describe('answers that cost an attempt', () => {
    it.each([
      ['502 uspacy_contract', 502, { error: 'uspacy_contract' }],
      ['500 internal_error', 500, { error: 'internal_error' }],
      ['404 not_found', 404, { error: 'not_found' }],
      ['an unknown code', 500, { error: 'a-code-nobody-knows' }],
      ['a body that is not JSON', 500, '<html>proxy error</html>'],
    ])(
      'treats %s as a processing error, not as an outage',
      async (_, status, body) => {
        answer = reply(
          status,
          typeof body === 'string' ? body : JSON.stringify(body),
        );

        const error = await failureOf(provider().transcribe(LINK));

        expect(error).toBeInstanceOf(ProcessingError);
        expect(error).not.toBeInstanceOf(TranscriberUnavailableError);
      },
    );

    it.each([
      ['not JSON', 'oops'],
      ['no transcript', '{"text":"x"}'],
      ['a transcript that is not text', '{"transcript":1}'],
    ])('rejects a 200 answer with %s', async (_, body) => {
      answer = reply(200, body);

      const error = await failureOf(provider().transcribe(LINK));

      expect(error).toBeInstanceOf(ProcessingError);
      expect(error).not.toBeInstanceOf(TranscriberUnavailableError);
    });

    it('rejects an answer bigger than the limit', async () => {
      answer = reply(200, JSON.stringify({ transcript: 'x'.repeat(2_000) }));

      const error = await failureOf(
        provider({ maxResponseBytes: 1_000 }).transcribe(LINK),
      );

      expect(error).toBeInstanceOf(ProcessingError);
      expect(error.message).toBe('gateway: answer is too large');
    });
  });

  describe('a gateway that cannot be reached', () => {
    it('is unavailable when nothing listens on the port', async () => {
      await new Promise<void>((done) => server.close(() => done()));

      const error = await failureOf(provider().transcribe(LINK));

      expect(error).toBeInstanceOf(TranscriberUnavailableError);
      expect(error.message).toBe('gateway: unreachable');
      // restore for afterEach
      server = createServer();
    });

    it('is unavailable when it does not answer in time', async () => {
      answer = () => {}; // never answers

      const error = await failureOf(
        provider({ timeoutMs: 50 }).transcribe(LINK),
      );

      expect(error).toBeInstanceOf(TranscriberUnavailableError);
      expect(error.message).toBe('gateway: no answer in 50 ms');
    });

    it('is unavailable when the connection drops in the middle of an answer', async () => {
      answer = (response) => {
        response.writeHead(200, { 'content-length': 1_000 });
        response.write('{"transcript":"cut');
        setTimeout(() => response.destroy(), 10);
      };

      await expect(provider().transcribe(LINK)).rejects.toBeInstanceOf(
        TranscriberUnavailableError,
      );
    });
  });

  it('tells the operator which setting to check when the gateway refuses a link: calls wait, no attempt is spent', async () => {
    answer = reply(400, JSON.stringify({ error: 'invalid_audio_url' }));

    const error = await failureOf(provider().transcribe(LINK));

    expect(error).toBeInstanceOf(TranscriberAuthError);
    expect(error.message).toContain('ALLOWED_AUDIO_HOSTS');
  });

  it('never puts the link, the key or the text of the gateway into an error', async () => {
    const hostile = `${LINK} ${KEY} secret-text`;
    const messages: string[] = [];
    const cases: [number, string][] = [
      [401, JSON.stringify({ error: hostile })],
      [502, JSON.stringify({ error: 'uspacy_contract', detail: hostile })],
      [400, hostile],
      [200, hostile],
      [503, hostile],
    ];

    for (const [status, body] of cases) {
      answer = reply(status, body);
      messages.push((await failureOf(provider().transcribe(LINK))).message);
    }
    await new Promise<void>((done) => server.close(() => done()));
    messages.push((await failureOf(provider().transcribe(LINK))).message);
    server = createServer();

    for (const message of messages) {
      for (const secret of [
        LINK,
        'fixture-1.mp3',
        'fixture-sig',
        KEY,
        'secret-text',
      ]) {
        expect(message).not.toContain(secret);
      }
    }
  });

  it('keeps a path prefix of the gateway address, with or without a slash', async () => {
    await provider({ url: `${url}/gateway` }).transcribe(LINK);
    await provider({ url: `${url}/gateway/` }).transcribe(LINK);

    expect(received.map((item) => item.url)).toEqual([
      '/gateway/transcribe',
      '/gateway/transcribe',
    ]);
  });

  it('puts the path before any query or fragment of the gateway address', async () => {
    await provider({ url: `${url}/gateway/?env=prod#x` }).transcribe(LINK);

    expect(received[0]!.url).toBe('/gateway/transcribe');
  });

  describe('a configuration that cannot work', () => {
    it('refuses an address with a user name or password', () => {
      expect(
        () =>
          new GatewayTranscriptionProvider({
            url: 'http://admin:secret@gateway.test',
            key: KEY,
          }),
      ).toThrow('user name or password');
    });

    it.each(['', 'not a url', 'ftp://gateway.test'])(
      'refuses the address %j with a clear message',
      (bad) => {
        expect(
          () => new GatewayTranscriptionProvider({ url: bad, key: KEY }),
        ).toThrow('http or https address');
      },
    );

    it.each([
      ['a trailing newline', `${KEY}\n`],
      ['spaces', 'key with spaces'],
      ['a name:key pair', `n8n:${KEY}`],
      ['nothing', ''],
    ])('refuses a key with %s: it cannot go into a header', (_, bad) => {
      expect(
        () =>
          new GatewayTranscriptionProvider({
            url: 'http://gateway.test',
            key: bad,
          }),
      ).toThrow('gateway key');
    });
  });
});
