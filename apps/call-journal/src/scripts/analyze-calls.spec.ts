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
import { analyzeCalls, parseRuns } from './analyze-calls.js';
import { openReadonlyPrisma } from './compare-models.js';

// fixtures: not a real key, phone or call
const KEY = 'sk-fixture-q7Zr3Lm9Xv2Kd8Wn5Tb1Hc4Gs6Jy0Fp';
const PHONE = '380000000001';
const MODEL = 'fixture-model';
const STORED_SUMMARY = 'маркер-збережена-суть';
const CALL_SUMMARY = 'маркер-нотатка-дзвінка';
const NEW_TICKET_SUMMARY = 'маркер-суть-нового-звернення';

interface Reply {
  has_content: boolean;
  is_technical?: boolean;
  ticket_status: string;
  products: string[];
  request_type: string | null;
}

const analysis = (reply: Reply) => ({
  status: 'completed',
  incomplete_details: null,
  output: [
    {
      type: 'message',
      content: [
        {
          type: 'output_text',
          text: JSON.stringify({
            has_content: reply.has_content,
            call_summary: CALL_SUMMARY,
            is_technical: reply.is_technical ?? true,
            ticket_id: null,
            ticket_summary: NEW_TICKET_SUMMARY,
            ticket_status: reply.ticket_status,
            products: reply.products,
            request_type: reply.request_type,
            company_index: null,
          }),
        },
      ],
    },
  ],
});

describe('analyzeCalls', () => {
  let db: TestDatabase;
  let server: Server;
  let baseUrl: string;
  let requests: Array<{ model: string; input: string }>;
  // a marker inside a transcript -> the answer, or an HTTP error status
  // an array: the answers of the successive requests for that marker
  let replies: Map<string, Reply | number | Array<Reply | number>>;
  let served: Map<string, number>;
  let lines: string[];
  let productNames: string[];
  let typeNames: string[];

  const provider = () =>
    new OpenAiLlmProvider({ baseUrl, key: KEY, model: MODEL });
  const run = (
    options: {
      limit?: number;
      ids?: number[];
      text?: boolean;
      runs?: number;
    } = {},
  ) =>
    analyzeCalls({
      prisma: db.prisma,
      model: MODEL,
      limit: options.limit ?? 20,
      ids: options.ids,
      provider: provider(),
      runs: options.runs,
      text: options.text ?? false,
      write: (line) => lines.push(line),
    });
  const output = () => lines.join('\n');

  const addCall = (
    n: number,
    text: string | null,
    extra: { hasContent?: boolean; ticketId?: number } = {},
  ) =>
    db.prisma.call.create({
      data: {
        unitalkCallId: `100000000${n}`,
        rawPayload: {},
        phone: PHONE,
        callSummary: STORED_SUMMARY,
        ...extra,
        ...(text === null ? {} : { transcript: { create: { text } } }),
      },
    });

  const addTicket = (
    status: 'IN_PROGRESS' | 'DONE',
    type: string,
    products: string[],
  ) =>
    db.prisma.ticket.create({
      data: {
        contact: PHONE,
        summary: STORED_SUMMARY,
        status,
        openedAt: new Date(),
        lastCallAt: new Date(),
        isTechnical: false,
        requestType: { connect: { name: type } },
        products: {
          create: products.map((name) => ({
            product: { connect: { name } },
          })),
        },
      },
    });

  beforeEach(async () => {
    db = await createTestDatabase();
    requests = [];
    replies = new Map();
    served = new Map();
    lines = [];
    productNames = (
      await db.prisma.product.findMany({ orderBy: { id: 'asc' } })
    ).map((p) => p.name);
    typeNames = (
      await db.prisma.requestType.findMany({ orderBy: { id: 'asc' } })
    ).map((t) => t.name);
    server = createServer((request: IncomingMessage, res: ServerResponse) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (body += chunk));
      request.on('end', () => {
        const parsed = JSON.parse(body) as { model: string; input: string };
        requests.push(parsed);
        const found = [...replies].find(([marker]) =>
          parsed.input.includes(marker),
        );
        let answer = found?.[1];
        if (found && Array.isArray(answer)) {
          const n = served.get(found[0]) ?? 0;
          served.set(found[0], n + 1);
          answer = answer[Math.min(n, answer.length - 1)];
        }
        const reply = answer ?? {
          has_content: true,
          ticket_status: 'IN_PROGRESS',
          products: [],
          request_type: null,
        };
        const status = typeof reply === 'number' ? reply : 200;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(
          typeof reply === 'number'
            ? '{"error":"secret-answer-text"}'
            : JSON.stringify(analysis(reply)),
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

  it('has the dictionaries to pick from', () => {
    expect(productNames.length).toBeGreaterThanOrEqual(2);
    expect(typeNames.length).toBeGreaterThanOrEqual(2);
  });

  it('prints no text of the calls, no summary, phone or key without --text', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, [
      productNames[0]!,
    ]);
    await addCall(1, 'маркер-транскрипт', {
      hasContent: true,
      ticketId: ticket.id,
    });

    await run();

    const text = output();
    expect(text).toContain('=== call');
    expect(text).not.toContain('маркер-транскрипт');
    expect(text).not.toContain(CALL_SUMMARY);
    expect(text).not.toContain(NEW_TICKET_SUMMARY);
    expect(text).not.toContain(STORED_SUMMARY);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain('1000000001');
    expect(text).not.toContain(KEY);
  });

  it('prints the transcript and the new summaries with --text, after a warning', async () => {
    await addCall(1, 'маркер-транскрипт');

    await run({ text: true });

    const text = output();
    expect(text).toContain('WARNING');
    expect(text.indexOf('WARNING')).toBeLessThan(text.indexOf('=== call'));
    expect(text).toContain('маркер-транскрипт');
    expect(text).toContain(CALL_SUMMARY);
    expect(text).toContain(NEW_TICKET_SUMMARY);
    // what is stored stays unread even then
    expect(text).not.toContain(STORED_SUMMARY);
    expect(text).not.toContain(PHONE);
  });

  it('marks the changed status, type and products against the stored ticket', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, [
      productNames[0]!,
    ]);
    await addCall(1, 'маркер-1', { hasContent: true, ticketId: ticket.id });
    replies.set('маркер-1', {
      has_content: true,
      ticket_status: 'DONE',
      products: [productNames[1]!],
      request_type: typeNames[1]!,
    });

    await run();

    const text = output();
    expect(text).toContain(
      `stored: has_content=true, status=IN_PROGRESS, type=${typeNames[0]}, products=[${productNames[0]}]`,
    );
    expect(text).toContain(
      `new:    has_content=true, status=DONE, type=${typeNames[1]}, products=[${productNames[1]}], is_technical=true`,
    );
    expect(text).toContain('changed: status, type, products');
    expect(text).toContain(
      'changed: has_content 0, status 1, type 1, products 1',
    );
  });

  it('does not count the same products in another order as a change', async () => {
    const ticket = await addTicket('DONE', typeNames[0]!, [
      productNames[0]!,
      productNames[1]!,
    ]);
    await addCall(1, 'маркер-1', { hasContent: true, ticketId: ticket.id });
    replies.set('маркер-1', {
      has_content: true,
      ticket_status: 'DONE',
      products: [productNames[1]!, productNames[0]!],
      request_type: typeNames[0]!,
    });

    await run();

    expect(output()).not.toMatch(/^changed: [a-z_]+(, [a-z_]+)*$/m);
    expect(output()).toContain(
      'changed: has_content 0, status 0, type 0, products 0',
    );
  });

  it('handles a call without a ticket', async () => {
    await addCall(1, 'маркер-1');

    await run();

    expect(output()).toContain('stored: no ticket, has_content=not processed');
    expect(output()).toContain('new:    has_content=true');
  });

  it('does not take null has_content (not processed yet) for a changed field', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, [
      productNames[0]!,
    ]);
    await addCall(1, 'маркер-1', { ticketId: ticket.id });
    replies.set('маркер-1', {
      has_content: true,
      ticket_status: 'DONE',
      products: [productNames[0]!],
      request_type: typeNames[0]!,
    });

    await run();

    expect(output()).toContain(
      `stored: has_content=not processed, status=IN_PROGRESS, type=${typeNames[0]}`,
    );
    expect(output()).toMatch(/^changed: status$/m);
    expect(output()).toContain(
      'changed: has_content 0, status 1, type 0, products 0',
    );
  });

  it('does not compare status, type and products of a ticket with several calls', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, [
      productNames[0]!,
    ]);
    await addCall(1, 'маркер-1', { hasContent: true, ticketId: ticket.id });
    await addCall(2, 'маркер-2', { hasContent: true, ticketId: ticket.id });
    replies.set('маркер-1', {
      has_content: true,
      ticket_status: 'DONE',
      products: [productNames[1]!],
      request_type: typeNames[1]!,
    });
    replies.set('маркер-2', {
      has_content: false,
      ticket_status: 'DONE',
      products: [],
      request_type: null,
    });

    await run();

    const text = output();
    expect(text).toContain(
      'shared ticket (2 calls): status, type, products not compared',
    );
    expect(text).not.toMatch(
      /^changed: ([a-z_]+, )*(status|type|products)(, [a-z_]+)*$/m,
    );
    // has_content is still compared
    expect(text).toMatch(/^changed: has_content$/m);
    expect(text).toContain(
      'changed: has_content 1, status 0, type 0, products 0',
    );
    expect(text).toContain('not compared (shared ticket): 2 calls');
    // the histograms of the new answers go on
    expect(text).toContain('new statuses: DONE: 1');
  });

  it('shows no shared mark for a ticket with one call', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, []);
    await addCall(1, 'маркер-1', { hasContent: true, ticketId: ticket.id });

    await run();

    expect(output()).not.toContain('shared ticket (');
    expect(output()).toContain('not compared (shared ticket): 0 calls');
  });

  it('shows a call without content as none and keeps it out of the histograms', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, [
      productNames[0]!,
    ]);
    await addCall(1, 'маркер-1', { hasContent: true, ticketId: ticket.id });
    replies.set('маркер-1', {
      has_content: false,
      ticket_status: 'DONE',
      products: [productNames[1]!],
      request_type: typeNames[1]!,
    });

    await run();

    const text = output();
    expect(text).toContain(
      'new:    has_content=false, status=none, type=none, products=[], is_technical=false',
    );
    expect(text).toMatch(/^changed: has_content$/m);
    expect(text).toContain(
      'changed: has_content 1, status 0, type 0, products 0',
    );
    expect(text).toContain('new statuses: -');
    expect(text).toContain('new types: -');
  });

  it('skips an empty transcript without a request', async () => {
    const empty = await addCall(1, ' \n\t ');

    await run();

    expect(requests).toHaveLength(0);
    expect(output()).toContain(`call ${empty.id}`);
    expect(output()).toContain('skipped: empty transcript');
    expect(output()).toContain('ok 0, errors 0, skipped 1');
  });

  it('goes on after an error of the model and counts it', async () => {
    await addCall(1, 'маркер-1');
    await addCall(2, 'маркер-2');
    await addCall(3, 'маркер-3');
    replies.set('маркер-1', 400);
    replies.set('маркер-2', 500);

    await run();

    const text = output();
    expect(requests).toHaveLength(3);
    expect(text).toContain('error: ProcessingError: llm: HTTP 400');
    expect(text).toContain(
      'error: LlmUnavailableError: llm: unavailable, HTTP 500',
    );
    expect(text).not.toContain('secret-answer-text');
    expect(text).toContain('calls: 3, ok 1, errors 2, skipped 0');
    expect(text).toMatch(/mean time: \d+ ms/);
  });

  it('counts the new statuses and types', async () => {
    await addCall(1, 'маркер-1');
    await addCall(2, 'маркер-2');
    replies.set('маркер-1', {
      has_content: true,
      ticket_status: 'DONE',
      products: [],
      request_type: typeNames[0]!,
    });

    await run();

    expect(output()).toContain('new statuses: DONE: 1, IN_PROGRESS: 1');
    expect(output()).toContain(`${typeNames[0]}: 1`);
    expect(output()).toContain('(none): 1');
    expect(output()).not.toMatch(/(^|[ ,])none: /m);
  });

  it('takes the first calls with a transcript by id, up to the limit', async () => {
    const first = await addCall(1, 'маркер-1');
    await addCall(2, null);
    const third = await addCall(3, 'маркер-3');
    await addCall(4, 'маркер-4');

    await run({ limit: 2 });

    expect(output()).toContain(`call ${first.id} `);
    expect(output()).toContain(`call ${third.id} `);
    expect(requests).toHaveLength(2);
    expect(requests.some((r) => r.input.includes('маркер-4'))).toBe(false);
    expect(output()).not.toContain('no transcript for ids');
  });

  it('names the ids without a transcript', async () => {
    const first = await addCall(1, 'маркер-1');
    const bare = await addCall(2, null);

    await run({ ids: [9999, bare.id, first.id] });

    expect(output()).toContain(`no transcript for ids: ${bare.id}, 9999`);
    expect(requests).toHaveLength(1);
  });

  it('takes the named calls when ids are given', async () => {
    await addCall(1, 'маркер-1');
    const second = await addCall(2, 'маркер-2');

    await run({ ids: [second.id], limit: 1 });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.input).toContain('маркер-2');
  });

  it('sends no candidates and the dictionaries of the database', async () => {
    await addCall(1, 'маркер-1');

    await run();

    const { input, model } = requests[0]!;
    expect(model).toBe(MODEL);
    expect(input).toContain('Кандидати (звернення цього клієнта):\nнемає');
    for (const name of [...productNames, ...typeNames]) {
      expect(input).toContain(name);
    }
    expect(input).toContain('маркер-1');
    // the gateway is not called: no companies in the request (D-62)
    expect(input).not.toContain('Компанії клієнта');
    expect(output()).toContain(
      'no candidate tickets are given: matching with an existing ticket (open or closed) is not checked',
    );
  });

  it('does not change the database', async () => {
    const ticket = await addTicket('IN_PROGRESS', typeNames[0]!, [
      productNames[0]!,
    ]);
    await addCall(1, 'маркер-1', { hasContent: true, ticketId: ticket.id });
    const dump = () => {
      const raw = new Database(db.file, { readonly: true });
      try {
        return JSON.stringify(
          ['calls', 'call_transcripts', 'tickets', 'ticket_products'].map(
            (table) => raw.prepare(`SELECT * FROM ${table}`).all(),
          ),
        );
      } finally {
        raw.close();
      }
    };
    const before = dump();
    const readonly = openReadonlyPrisma(db.file);
    try {
      await analyzeCalls({
        prisma: readonly,
        model: MODEL,
        limit: 20,
        provider: provider(),
        text: true,
        write: () => undefined,
      });
      // the connection itself cannot write
      await expect(
        readonly.call.updateMany({ data: { attempts: 9 } }),
      ).rejects.toThrow();
      await expect(readonly.ticket.deleteMany({})).rejects.toThrow();
    } finally {
      await readonly.$disconnect();
    }

    expect(dump()).toBe(before);
  });

  it('prints the ticket id next to the call id', async () => {
    const ticket = await addTicket('DONE', typeNames[0]!, []);
    const call = await addCall(1, 'маркер-1', {
      hasContent: true,
      ticketId: ticket.id,
    });
    const bare = await addCall(2, 'маркер-2');

    await run();

    expect(output()).toContain(`=== call ${call.id} ticket ${ticket.id} ===`);
    expect(output()).toContain(`=== call ${bare.id} ===`);
  });

  describe('--runs', () => {
    const reply = (status: string, type = typeNames[0]!): Reply => ({
      has_content: true,
      ticket_status: status,
      products: [],
      request_type: type,
    });

    it('makes one request per call and prints no runs line by default', async () => {
      await addCall(1, 'маркер-1');

      await run();

      expect(requests).toHaveLength(1);
      expect(output()).not.toContain('runs:');
      expect(output()).not.toContain('unstable calls');
    });

    it('marks a call stable when all runs agree', async () => {
      await addCall(1, 'маркер-1');
      replies.set('маркер-1', reply('DONE'));

      await run({ runs: 3 });

      expect(requests).toHaveLength(3);
      expect(output()).toContain('runs: 3, stable');
      expect(output()).toContain('unstable calls: 0');
    });

    it('names the differing fields and their variants', async () => {
      await addCall(1, 'маркер-1');
      await addCall(2, 'маркер-2');
      replies.set('маркер-1', [
        reply('DONE', typeNames[0]!),
        reply('IN_PROGRESS', typeNames[0]!),
        reply('DONE', typeNames[1]!),
      ]);
      replies.set('маркер-2', reply('DONE'));

      await run({ runs: 3 });

      const text = output();
      expect(requests).toHaveLength(6);
      expect(text).toContain('runs: 3, differs: status, type');
      expect(text).toContain(
        `variants: status: DONE|IN_PROGRESS; type: ${[typeNames[0], typeNames[1]].sort().join('|')}`,
      );
      expect(text).toContain('runs: 3, stable');
      expect(text).toContain('unstable calls: 1');
      // the first run decides the new values and the histograms
      expect(text).toContain('new statuses: DONE: 2');
    });

    it('sees different products in another order as the same', async () => {
      await addCall(1, 'маркер-1');
      replies.set('маркер-1', [
        { ...reply('DONE'), products: [productNames[0]!, productNames[1]!] },
        { ...reply('DONE'), products: [productNames[1]!, productNames[0]!] },
      ]);

      await run({ runs: 2 });

      expect(output()).toContain('runs: 2, stable');
    });

    it('counts a failed run as an error and goes on', async () => {
      await addCall(1, 'маркер-1');
      await addCall(2, 'маркер-2');
      replies.set('маркер-1', [reply('DONE'), 500, reply('DONE')]);

      await run({ runs: 3 });

      const text = output();
      expect(requests).toHaveLength(6);
      expect(text).toContain('calls: 2, runs ok 5, errors 1, skipped 0');
      expect(text).toContain('run 2/3 error: LlmUnavailableError');
      expect(text).toContain('runs: 3, stable');
    });

    it('does not call a call stable when fewer than two runs succeeded', async () => {
      await addCall(1, 'маркер-1');
      await addCall(2, 'маркер-2');
      await addCall(3, 'маркер-3');
      replies.set('маркер-1', [reply('DONE'), 500, 500]);
      replies.set('маркер-2', [500, 500, 500]);
      replies.set('маркер-3', [reply('DONE'), reply('IN_PROGRESS'), 500]);

      await run({ runs: 3 });

      const text = output();
      expect(text).toContain('runs: 1 of 3 ok, not enough to compare');
      expect(text).toContain('runs: 0 of 3 ok, not enough to compare');
      // two of three agree on nothing: it is compared, not "not enough"
      expect(text).toContain('runs: 2 of 3 ok, differs: status');
      expect(text).not.toContain(', stable');
      expect(text).toContain('unstable calls: 1');
    });

    it('calls two successful runs of three stable when they agree', async () => {
      await addCall(1, 'маркер-1');
      replies.set('маркер-1', [reply('DONE'), 500, reply('DONE')]);

      await run({ runs: 3 });

      expect(output()).toContain('runs: 2 of 3 ok, stable');
    });

    it('compares is_technical between the runs', async () => {
      await addCall(1, 'маркер-1');
      replies.set('маркер-1', [
        { ...reply('DONE'), is_technical: true },
        { ...reply('DONE'), is_technical: false },
      ]);

      await run({ runs: 2 });

      expect(output()).toContain('runs: 2, differs: is_technical');
      expect(output()).toContain('variants: is_technical: false|true');
    });

    it('does not prefix the error with the run number for one run', async () => {
      await addCall(1, 'маркер-1');
      replies.set('маркер-1', 500);

      await run();

      expect(output()).toContain('error: LlmUnavailableError');
      expect(output()).not.toContain('run 1/1');
      expect(output()).toContain('calls: 1, ok 0, errors 1, skipped 0');
    });

    it.each(['0', '6', '-1', '1.5', 'x', '', '0x2'])(
      'rejects --runs %j',
      (value) => {
        expect(() => parseRuns(value)).toThrow('--runs');
      },
    );

    it.each([
      ['1', 1],
      ['5', 5],
    ])('accepts --runs %s', (value, expected) => {
      expect(parseRuns(value)).toBe(expected);
    });
  });
});
