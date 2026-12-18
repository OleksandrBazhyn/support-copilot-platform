import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { OpenAiLlmProvider } from '../processing/openai.llm.provider.js';
import { compareModels, openReadonlyPrisma } from './compare-models.js';

// fixtures: not a real key, phone or call
const KEY = 'sk-fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp';
const PHONE = '380000000001';
const MODEL_A = 'fixture-model-a';
const MODEL_B = 'fixture-model-b';

const note = (summary: string) => ({
  status: 'completed',
  incomplete_details: null,
  output: [
    {
      type: 'message',
      content: [
        {
          type: 'output_text',
          text: JSON.stringify({
            has_content: true,
            call_summary: summary,
            is_technical: true,
          }),
        },
      ],
    },
  ],
});

describe('compareModels', () => {
  let db: TestDatabase;
  let server: Server;
  let baseUrl: string;
  let requests: Array<{ model: string; input: string }>;
  // model -> HTTP status of its answer
  let statusOf: Record<string, number>;
  let lines: string[];

  const run = (options: { limit?: number; ids?: number[] } = {}) =>
    compareModels({
      prisma: db.prisma,
      models: [MODEL_A, MODEL_B],
      limit: options.limit ?? 20,
      ids: options.ids,
      createProvider: (model) =>
        new OpenAiLlmProvider({ baseUrl, key: KEY, model }),
      write: (line) => lines.push(line),
    });
  const output = () => lines.join('\n');

  const addCall = (n: number, text: string | null) =>
    db.prisma.call.create({
      data: {
        unitalkCallId: `100000000${n}`,
        rawPayload: {},
        phone: PHONE,
        ...(text === null ? {} : { transcript: { create: { text } } }),
      },
    });

  beforeEach(async () => {
    db = await createTestDatabase();
    requests = [];
    statusOf = {};
    lines = [];
    server = createServer((request: IncomingMessage, res: ServerResponse) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (body += chunk));
      request.on('end', () => {
        const parsed = JSON.parse(body) as { model: string; input: string };
        requests.push(parsed);
        const status = statusOf[parsed.model] ?? 200;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(
          status === 200
            ? JSON.stringify(note(`нотатка від ${parsed.model}`))
            : '{"error":"secret-answer-text"}',
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await db.cleanup();
  });

  it('takes the first calls with a transcript by id, up to the limit', async () => {
    const first = await addCall(1, 'Тестовий текст 1');
    await addCall(2, null);
    const third = await addCall(3, 'Тестовий текст 3');
    await addCall(4, 'Тестовий текст 4');

    await run({ limit: 2 });

    expect(output()).toContain(`call ${first.id}`);
    expect(output()).toContain(`call ${third.id}`);
    expect(output()).not.toContain('Тестовий текст 4');
    // 2 calls x 2 models
    expect(requests).toHaveLength(4);
  });

  it('takes the named calls when ids are given', async () => {
    await addCall(1, 'Тестовий текст 1');
    const second = await addCall(2, 'Тестовий текст 2');

    await run({ ids: [second.id] });

    expect(output()).toContain('Тестовий текст 2');
    expect(output()).not.toContain('Тестовий текст 1');
  });

  it('skips an empty transcript without a request', async () => {
    const empty = await addCall(1, ' \n\t ');

    await run();

    expect(requests).toHaveLength(0);
    expect(output()).toContain(`call ${empty.id}`);
    expect(output()).toContain('skipped: empty transcript');
  });

  it('prints the id, the transcript and the answer of each model, but no phone or key', async () => {
    const call = await addCall(1, 'Тестовий текст');

    await run();

    const text = output();
    expect(text).toContain(`call ${call.id}`);
    expect(text).toContain('Тестовий текст');
    for (const model of [MODEL_A, MODEL_B]) {
      expect(text).toContain(model);
      expect(text).toContain(`нотатка від ${model}`);
    }
    expect(text).toMatch(/has_content: true/);
    expect(text).toMatch(/is_technical: true/);
    expect(text).toMatch(/\d+ ms/);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain('1000000001');
    expect(text).not.toContain(KEY);
  });

  it('goes on after the error of one model and counts it in the summary', async () => {
    statusOf[MODEL_A] = 400;
    await addCall(1, 'Тестовий текст 1');
    await addCall(2, 'Тестовий текст 2');

    await run();

    const text = output();
    expect(requests.filter((r) => r.model === MODEL_B)).toHaveLength(2);
    expect(text).toContain('error: ProcessingError: llm: HTTP 400');
    expect(text).not.toContain('secret-answer-text');
    expect(text).toMatch(new RegExp(`${MODEL_A}: ok 0, errors 2`));
    expect(text).toMatch(
      new RegExp(`${MODEL_B}: ok 2, errors 0, mean \\d+ ms`),
    );
  });

  it('asks the models one after another', async () => {
    await addCall(1, 'Тестовий текст 1');

    await run();

    expect(requests.map((r) => r.model)).toEqual([MODEL_A, MODEL_B]);
  });

  it('does not change the database', async () => {
    await addCall(1, 'Тестовий текст 1');
    const dump = () => {
      const raw = new Database(db.file, { readonly: true });
      try {
        return JSON.stringify([
          raw.prepare('SELECT * FROM calls').all(),
          raw.prepare('SELECT * FROM call_transcripts').all(),
        ]);
      } finally {
        raw.close();
      }
    };
    const before = dump();
    const readonly = openReadonlyPrisma(db.file);
    try {
      await compareModels({
        prisma: readonly,
        models: [MODEL_A],
        limit: 20,
        createProvider: (model) =>
          new OpenAiLlmProvider({ baseUrl, key: KEY, model }),
        write: () => undefined,
      });
      // the connection itself cannot write
      await expect(
        readonly.call.updateMany({ data: { attempts: 9 } }),
      ).rejects.toThrow();
    } finally {
      await readonly.$disconnect();
    }

    expect(dump()).toBe(before);
  });
});
