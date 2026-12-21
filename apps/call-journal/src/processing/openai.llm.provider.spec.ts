import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  LlmAuthError,
  LlmUnavailableError,
  ProcessingError,
} from './processing.errors.js';
import { OpenAiLlmProvider } from './openai.llm.provider.js';

// fixtures: not a real key, not a real call
const KEY = 'sk-fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp';
const MODEL = 'fixture-model';
const TRANSCRIPT = 'Клієнт: fixture-розмова про помилку у звіті.';
const SUMMARY = 'fixture-нотатка про помилку.';

interface Received {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}

const withText = (text: string, extra = {}) =>
  JSON.stringify({
    status: 'completed',
    incomplete_details: null,
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    ...extra,
  });
const completed = (note: unknown, extra = {}) =>
  withText(JSON.stringify(note), extra);
const technicalNote = {
  has_content: true,
  call_summary: SUMMARY,
  is_technical: true,
};

describe('OpenAiLlmProvider', () => {
  let server: Server;
  let baseUrl: string;
  let received: Received[];
  // one handler per request, the last one repeats
  let answers: Array<(response: ServerResponse) => void>;

  const provider = (overrides = {}) =>
    new OpenAiLlmProvider({ baseUrl, key: KEY, model: MODEL, ...overrides });
  const reply =
    (status: number, body: string) =>
    (response: ServerResponse): void => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body);
    };
  const failureOf = async (call: Promise<unknown>) => {
    try {
      await call;
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected the call to fail');
  };
  // nothing of the input may reach a message that is stored and logged
  const expectClean = (error: Error) => {
    for (const secret of [KEY, TRANSCRIPT, SUMMARY, 'secret-answer-text']) {
      expect(error.message).not.toContain(secret);
    }
  };

  beforeEach(async () => {
    received = [];
    answers = [reply(200, completed(technicalNote))];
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
      request.on('end', () =>
        answers[Math.min(received.length, answers.length) - 1]!(response),
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });

  describe('the request', () => {
    it('posts to /v1/responses with the key, the model and the transcript', async () => {
      await provider().writeNote(TRANSCRIPT);

      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        method: 'POST',
        url: '/v1/responses',
      });
      expect(received[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(received[0]!.headers['content-type']).toBe('application/json');
      const body = JSON.parse(received[0]!.body);
      expect(body).toMatchObject({
        model: MODEL,
        store: false,
        reasoning: { effort: 'none' },
        max_output_tokens: 500,
        text: {
          verbosity: 'low',
          format: {
            type: 'json_schema',
            name: 'call_note',
            strict: true,
            schema: {
              type: 'object',
              properties: {
                has_content: { type: 'boolean' },
                call_summary: { type: 'string' },
                is_technical: { type: 'boolean' },
              },
              required: ['has_content', 'call_summary', 'is_technical'],
              additionalProperties: false,
            },
          },
        },
      });
      expect(body.input).toContain(TRANSCRIPT);
      expect(body.instructions).toEqual(expect.any(String));
    });

    it('keeps a path prefix of the base address', async () => {
      await provider({ baseUrl: `${baseUrl}/proxy/` }).writeNote(TRANSCRIPT);

      expect(received[0]!.url).toBe('/proxy/v1/responses');
    });

    it('rejects a key that cannot go into a header', () => {
      expect(() => provider({ key: 'bad key\n' })).toThrow(/key/);
    });
  });

  describe('a valid answer', () => {
    it('returns the note of a call with content', async () => {
      await expect(provider().writeNote(TRANSCRIPT)).resolves.toEqual(
        technicalNote,
      );
    });

    it('returns the note of a call without content, never technical', async () => {
      answers = [
        reply(
          200,
          completed({
            has_content: false,
            call_summary: '',
            is_technical: true,
          }),
        ),
      ];

      await expect(provider().writeNote(TRANSCRIPT)).resolves.toEqual({
        has_content: false,
        call_summary: '',
        is_technical: false,
      });
    });

    it('drops the note of a call without content', async () => {
      answers = [
        reply(
          200,
          completed({
            has_content: false,
            call_summary: 'a note nobody asked for',
            is_technical: false,
          }),
        ),
      ];

      await expect(provider().writeNote(TRANSCRIPT)).resolves.toMatchObject({
        call_summary: '',
      });
    });

    it('joins the text parts of the message items and skips others', async () => {
      const text = JSON.stringify(technicalNote);
      answers = [
        reply(
          200,
          JSON.stringify({
            status: 'completed',
            output: [
              { type: 'reasoning', summary: [] },
              {
                type: 'message',
                content: [
                  { type: 'output_text', text: text.slice(0, 10) },
                  { type: 'output_text', text: text.slice(10) },
                ],
              },
            ],
          }),
        ),
      ];

      await expect(provider().writeNote(TRANSCRIPT)).resolves.toEqual(
        technicalNote,
      );
    });
  });

  describe('an invalid answer', () => {
    const invalid: Array<[string, string]> = [
      ['not JSON in the text', withText('{oops secret-answer-text')],
      [
        'JSON of another shape',
        completed({ has_content: 'yes', call_summary: 1 }),
      ],
      ['a missing field', completed({ has_content: true })],
      [
        'content without a note',
        completed({
          has_content: true,
          call_summary: '  ',
          is_technical: true,
        }),
      ],
      ['a body that is not JSON', 'secret-answer-text'],
      [
        'a body of another shape',
        JSON.stringify({ output: 'secret-answer-text' }),
      ],
      [
        'no message at all',
        JSON.stringify({ status: 'completed', output: [] }),
      ],
      [
        'a refusal',
        JSON.stringify({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [{ type: 'refusal', refusal: 'secret-answer-text' }],
            },
          ],
        }),
      ],
      ['a failed status', completed(technicalNote, { status: 'failed' })],
    ];

    it.each(invalid)(
      '%s: one repeat, then ProcessingError',
      async (_case, body) => {
        answers = [reply(200, body)];

        const error = await failureOf(provider().writeNote(TRANSCRIPT));

        expect(error).toBeInstanceOf(ProcessingError);
        expect(error).not.toBeInstanceOf(LlmUnavailableError);
        expect(received).toHaveLength(2);
        expectClean(error);
      },
    );

    it.each([
      ['max_output_tokens', 'llm: answer cut off (max_output_tokens)'],
      [undefined, 'llm: answer cut off'],
    ])(
      'a cut answer (reason %s): no repeat, the reason in the message',
      async (reason, message) => {
        answers = [
          reply(
            200,
            completed(technicalNote, {
              status: 'incomplete',
              incomplete_details: reason === undefined ? null : { reason },
            }),
          ),
        ];

        const error = await failureOf(provider().writeNote(TRANSCRIPT));

        expect(error).toBeInstanceOf(ProcessingError);
        expect(error).not.toBeInstanceOf(LlmUnavailableError);
        expect(error.message).toBe(message);
        expect(received).toHaveLength(1);
        expectClean(error);
      },
    );

    it('keeps free text of the cut reason out of the message', async () => {
      answers = [
        reply(
          200,
          completed(technicalNote, {
            status: 'incomplete',
            incomplete_details: { reason: 'secret-answer-text' },
          }),
        ),
      ];

      const error = await failureOf(provider().writeNote(TRANSCRIPT));

      expect(error.message).toBe('llm: answer cut off');
      expect(received).toHaveLength(1);
    });

    it('succeeds when the repeat is valid', async () => {
      answers = [
        reply(200, 'secret-answer-text'),
        reply(200, completed(technicalNote)),
      ];

      await expect(provider().writeNote(TRANSCRIPT)).resolves.toEqual(
        technicalNote,
      );
      expect(received).toHaveLength(2);
    });

    it('does not repeat when the repeat fails to connect', async () => {
      answers = [reply(200, 'secret-answer-text'), reply(503, '')];

      const error = await failureOf(provider().writeNote(TRANSCRIPT));

      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(received).toHaveLength(2);
    });
  });

  describe('an unavailable LLM', () => {
    it.each([408, 409, 429, 500, 502, 503, 529])(
      'HTTP %i: LlmUnavailableError, no repeat',
      async (status) => {
        answers = [reply(status, 'secret-answer-text')];

        const error = await failureOf(provider().writeNote(TRANSCRIPT));

        expect(error).toBeInstanceOf(LlmUnavailableError);
        expect(error).not.toBeInstanceOf(LlmAuthError);
        expect(received).toHaveLength(1);
        expectClean(error);
      },
    );

    it('a connection that is cut: LlmUnavailableError, no repeat', async () => {
      answers = [(response) => response.destroy()];

      const error = await failureOf(provider().writeNote(TRANSCRIPT));

      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(received).toHaveLength(1);
      expectClean(error);
    });

    it('nothing listens: LlmUnavailableError without the address', async () => {
      const dead = provider({ baseUrl: 'http://127.0.0.1:9' });

      const error = await failureOf(dead.writeNote(TRANSCRIPT));

      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(error.message).not.toContain('127.0.0.1');
      expectClean(error);
    });

    it('no answer in time: LlmUnavailableError, no repeat', async () => {
      answers = [() => undefined];

      const error = await failureOf(
        provider({ timeoutMs: 100 }).writeNote(TRANSCRIPT),
      );

      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(received).toHaveLength(1);
      expectClean(error);
    });

    it('a body that stalls after the headers also times out', async () => {
      answers = [
        (response) => {
          response.writeHead(200, { 'content-length': 1000 });
          response.write('{');
        },
      ];

      const error = await failureOf(
        provider({ timeoutMs: 100 }).writeNote(TRANSCRIPT),
      );

      expect(error).toBeInstanceOf(LlmUnavailableError);
    });
  });

  describe('a rejected key', () => {
    it.each([401, 403])('HTTP %i: LlmAuthError, no repeat', async (status) => {
      answers = [reply(status, 'secret-answer-text')];

      const error = await failureOf(provider().writeNote(TRANSCRIPT));

      expect(error).toBeInstanceOf(LlmAuthError);
      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(received).toHaveLength(1);
      expectClean(error);
    });
  });

  describe('another refusal of the request', () => {
    it.each([400, 404, 422])(
      'HTTP %i: ProcessingError, no repeat',
      async (status) => {
        answers = [reply(status, 'secret-answer-text')];

        const error = await failureOf(provider().writeNote(TRANSCRIPT));

        expect(error).toBeInstanceOf(ProcessingError);
        expect(error).not.toBeInstanceOf(LlmUnavailableError);
        expect(received).toHaveLength(1);
        expectClean(error);
      },
    );
  });
});
