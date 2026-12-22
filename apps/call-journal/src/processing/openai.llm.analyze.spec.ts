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
import { ANALYSIS_INSTRUCTIONS, NOTE_INSTRUCTIONS } from './llm.prompt.js';
import { OpenAiLlmProvider } from './openai.llm.provider.js';
import type { CallAnalysisInput } from './llm.provider.js';

// fixtures: not a real key, not a real call
const KEY = 'sk-fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp';
const MODEL = 'fixture-model';
const TRANSCRIPT = 'Клієнт: fixture-розмова про помилку у звіті.';
const SUMMARY = 'fixture-нотатка про помилку.';
const TICKET_SUMMARY = 'fixture-суть звернення.';

interface Received {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}

const input: CallAnalysisInput = {
  transcript: TRANSCRIPT,
  candidates: [
    {
      id: 11,
      summary: 'fixture-суть першого',
      status: 'IN_PROGRESS',
      products: ['Звітність'],
      requestType: 'Помилка',
      companyTitle: 'Тест ТОВ',
      calls: [],
    },
    {
      id: 12,
      summary: 'fixture-суть другого',
      status: 'TASK_ASSIGNED',
      products: [],
      requestType: null,
      companyTitle: null,
      calls: [],
    },
  ],
  products: [
    { name: 'Звітність', description: 'fixture-опис звітності' },
    { name: 'КЕП', description: null },
  ],
  requestTypes: ['Помилка', 'Консультація', 'Інше'],
  companies: [
    { title: 'Тест ТОВ', edrpou: '12345678' },
    { title: 'Тест ФОП', edrpou: null },
  ],
};
const noLists: CallAnalysisInput = {
  transcript: TRANSCRIPT,
  candidates: [],
  products: [],
  requestTypes: [],
  companies: [],
};

const analysis = {
  has_content: true,
  call_summary: SUMMARY,
  is_technical: true,
  ticket_id: 11,
  ticket_summary: TICKET_SUMMARY,
  ticket_status: 'DONE',
  products: ['Звітність', 'КЕП'],
  request_type: 'Помилка',
  company_index: 2,
};
const neutral = {
  has_content: false,
  call_summary: '',
  is_technical: false,
  ticket_id: null,
  ticket_summary: '',
  ticket_status: 'IN_PROGRESS',
  products: [],
  request_type: null,
  company_index: null,
};

const withText = (text: string) =>
  JSON.stringify({
    status: 'completed',
    incomplete_details: null,
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  });
const completed = (value: unknown) => withText(JSON.stringify(value));

describe('OpenAiLlmProvider.analyzeCall', () => {
  let server: Server;
  let baseUrl: string;
  let received: Received[];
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
  const expectClean = (error: Error) => {
    for (const secret of [
      KEY,
      TRANSCRIPT,
      SUMMARY,
      TICKET_SUMMARY,
      'secret-answer-text',
    ]) {
      expect(error.message).not.toContain(secret);
    }
  };

  beforeEach(async () => {
    received = [];
    answers = [reply(200, completed(analysis))];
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
    it('posts the transcript, candidates and product descriptions with a strict schema built from the input', async () => {
      await provider().analyzeCall(input);

      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        method: 'POST',
        url: '/v1/responses',
      });
      expect(received[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
      const body = JSON.parse(received[0]!.body);
      expect(body).toMatchObject({
        model: MODEL,
        store: false,
        reasoning: { effort: 'none' },
        text: { format: { type: 'json_schema', strict: true } },
      });
      expect(body.input).toContain(TRANSCRIPT);
      expect(body.input).toContain('fixture-суть першого');
      expect(body.input).toContain('fixture-суть другого');
      expect(body.input).toContain('fixture-опис звітності');
      expect(body.instructions).toEqual(expect.any(String));
      // D-72: two long summaries in Cyrillic; a lower limit cuts the answer
      expect(body.max_output_tokens).toBe(2000);

      const { schema, name } = body.text.format;
      expect(name).toBe('call_analysis');
      expect(schema.additionalProperties).toBe(false);
      expect(schema.required.sort()).toEqual(Object.keys(analysis).sort());
      expect(Object.keys(schema.properties).sort()).toEqual(
        Object.keys(analysis).sort(),
      );
      expect(schema.properties.ticket_id.enum).toEqual([11, 12, null]);
      expect(schema.properties.ticket_status.enum).toEqual([
        'IN_PROGRESS',
        'TASK_ASSIGNED',
        'DONE',
      ]);
      expect(schema.properties.products).toMatchObject({
        type: 'array',
        items: { type: 'string', enum: ['Звітність', 'КЕП'] },
      });
      expect(schema.properties.request_type.enum).toEqual([
        'Помилка',
        'Консультація',
        'Інше',
        null,
      ]);
      // numbers from 1, like the numbered list in the input (D-62)
      expect(schema.properties.company_index).toEqual({
        type: ['integer', 'null'],
        enum: [1, 2, null],
      });
      expect(body.input).toContain('Компанії клієнта:');
      expect(body.input).toContain('1. Тест ТОВ, ЄДРПОУ: 12345678');
      expect(body.input).toContain('2. Тест ФОП, ЄДРПОУ: немає');
      expect(body.input).toContain('компанія: Тест ТОВ');
      expect(JSON.stringify(schema)).not.toMatch(
        /allOf|oneOf|"not"|"if"|anyOf/,
      );
    });

    it('sends the analysis prompt for analyzeCall and the note prompt for writeNote', async () => {
      const note = {
        has_content: true,
        call_summary: SUMMARY,
        is_technical: false,
      };
      answers = [reply(200, completed(analysis)), reply(200, completed(note))];

      await provider().analyzeCall(input);
      await provider().writeNote(TRANSCRIPT);

      expect(JSON.parse(received[0]!.body).instructions).toBe(
        ANALYSIS_INSTRUCTIONS,
      );
      expect(JSON.parse(received[1]!.body).instructions).toBe(
        NOTE_INSTRUCTIONS,
      );
    });

    it('builds the empty lists so that only null (ids, types) or nothing (products) is allowed', async () => {
      answers = [
        reply(
          200,
          completed({
            ...analysis,
            ticket_id: null,
            products: [],
            request_type: null,
          }),
        ),
      ];
      await provider().analyzeCall(noLists);

      const { schema } = JSON.parse(received[0]!.body).text.format;
      expect(schema.properties.ticket_id.enum).toEqual([null]);
      expect(schema.properties.request_type.enum).toEqual([null]);
      expect(schema.properties.company_index.enum).toEqual([null]);
      expect(JSON.parse(received[0]!.body).input).not.toContain(
        'Компанії клієнта',
      );
      expect(schema.properties.products.maxItems).toBe(0);
      expect(schema.properties.products.items.enum).toBeUndefined();
    });
  });

  describe('a valid answer', () => {
    it('returns the analysis with a candidate', async () => {
      await expect(provider().analyzeCall(input)).resolves.toEqual(analysis);
    });

    it('returns a new ticket (ticket_id null) even when there are candidates', async () => {
      const value = { ...analysis, ticket_id: null };
      answers = [reply(200, completed(value))];

      await expect(provider().analyzeCall(input)).resolves.toEqual(value);
    });

    it('returns the analysis without candidates', async () => {
      const value = {
        ...analysis,
        ticket_id: null,
        products: [],
        request_type: null,
        company_index: null,
      };
      answers = [reply(200, completed(value))];

      await expect(provider().analyzeCall(noLists)).resolves.toEqual(value);
    });

    it('normalizes a call without content: the ticket fields are ignored', async () => {
      answers = [
        reply(
          200,
          completed({
            has_content: false,
            call_summary: 'a note nobody asked for',
            is_technical: true,
            ticket_id: 12,
            ticket_summary: 'ignored',
            ticket_status: 'DONE',
            products: ['КЕП'],
            request_type: 'Помилка',
            company_index: 1,
          }),
        ),
      ];

      await expect(provider().analyzeCall(input)).resolves.toEqual(neutral);
    });

    it('ignores even out-of-list ticket fields of a call without content', async () => {
      answers = [
        reply(
          200,
          completed({
            ...neutral,
            ticket_id: 999,
            ticket_status: 'UNPROCESSED',
            products: ['Невідомий'],
            request_type: 'Невідомий',
            company_index: 99,
          }),
        ),
      ];

      await expect(provider().analyzeCall(input)).resolves.toEqual(neutral);
      expect(received).toHaveLength(1);
    });
  });

  describe('an invalid answer', () => {
    const invalid: Array<[string, unknown]> = [
      ['ticket_id outside the candidates', { ...analysis, ticket_id: 999 }],
      ['a non-integer ticket_id', { ...analysis, ticket_id: 11.5 }],
      ['ticket_id as a string', { ...analysis, ticket_id: '11' }],
      ['a product outside the reference', { ...analysis, products: ['Нема'] }],
      [
        'a repeated product',
        { ...analysis, products: ['Звітність', 'Звітність'] },
      ],
      ['status UNPROCESSED', { ...analysis, ticket_status: 'UNPROCESSED' }],
      ['an unknown status', { ...analysis, ticket_status: 'WAT' }],
      ['request_type outside the list', { ...analysis, request_type: 'Нема' }],
      ['content with an empty call_summary', { ...analysis, call_summary: '' }],
      [
        'a missing field',
        (({ request_type: _omitted, ...rest }) => rest)(analysis),
      ],
    ];

    it.each(invalid)(
      '%s: one repeat, then ProcessingError',
      async (_case, value) => {
        answers = [reply(200, completed(value))];

        const error = await failureOf(provider().analyzeCall(input));

        expect(error).toBeInstanceOf(ProcessingError);
        expect(error).not.toBeInstanceOf(LlmUnavailableError);
        expect(received).toHaveLength(2);
        expectClean(error);
      },
    );

    it('a candidate id is not valid when there are no candidates', async () => {
      answers = [reply(200, completed(analysis))];

      const error = await failureOf(provider().analyzeCall(noLists));

      expect(error).toBeInstanceOf(ProcessingError);
      expect(received).toHaveLength(2);
    });

    it('keeps a company number outside the list: the writer ignores it (D-62)', async () => {
      const value = { ...analysis, company_index: 99 };
      answers = [reply(200, completed(value))];

      await expect(provider().analyzeCall(input)).resolves.toEqual(value);
      expect(received).toHaveLength(1);
    });

    it('a non-integer company number is invalid', async () => {
      answers = [reply(200, completed({ ...analysis, company_index: 1.5 }))];

      const error = await failureOf(provider().analyzeCall(input));

      expect(error).toBeInstanceOf(ProcessingError);
      expect(received).toHaveLength(2);
    });

    it('succeeds when the repeat is valid', async () => {
      answers = [
        reply(200, completed({ ...analysis, ticket_id: 999 })),
        reply(200, completed(analysis)),
      ];

      await expect(provider().analyzeCall(input)).resolves.toEqual(analysis);
      expect(received).toHaveLength(2);
    });
  });

  describe('errors', () => {
    it.each([408, 409, 429, 500, 503])(
      'HTTP %i: LlmUnavailableError, no repeat',
      async (status) => {
        answers = [reply(status, 'secret-answer-text')];

        const error = await failureOf(provider().analyzeCall(input));

        expect(error).toBeInstanceOf(LlmUnavailableError);
        expect(error).not.toBeInstanceOf(LlmAuthError);
        expect(received).toHaveLength(1);
        expectClean(error);
      },
    );

    it('a connection that is cut: LlmUnavailableError, no repeat', async () => {
      answers = [(response) => response.destroy()];

      const error = await failureOf(provider().analyzeCall(input));

      expect(error).toBeInstanceOf(LlmUnavailableError);
      expect(received).toHaveLength(1);
      expectClean(error);
    });

    it.each([401, 403])('HTTP %i: LlmAuthError, no repeat', async (status) => {
      answers = [reply(status, 'secret-answer-text')];

      const error = await failureOf(provider().analyzeCall(input));

      expect(error).toBeInstanceOf(LlmAuthError);
      expect(received).toHaveLength(1);
      expectClean(error);
    });

    it.each([400, 404, 422])(
      'HTTP %i: ProcessingError, no repeat',
      async (status) => {
        answers = [reply(status, 'secret-answer-text')];

        const error = await failureOf(provider().analyzeCall(input));

        expect(error).toBeInstanceOf(ProcessingError);
        expect(error).not.toBeInstanceOf(LlmUnavailableError);
        expect(received).toHaveLength(1);
        expectClean(error);
      },
    );
  });
});
