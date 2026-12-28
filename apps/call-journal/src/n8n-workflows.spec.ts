import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  findLeaks,
  type Workflow as Clean,
} from '../../../infra/n8n/sanitize.mjs';

const WORKFLOWS_DIR = join(import.meta.dirname, '../../../infra/n8n/workflows');

interface Node {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  credentials?: Record<string, Record<string, unknown>>;
}
interface Workflow {
  name: string;
  nodes: Node[];
  connections: Record<
    string,
    Record<string, Array<Array<{ node: string }> | null>>
  >;
  pinData?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

const load = async (file: string): Promise<Workflow> =>
  JSON.parse(await readFile(join(WORKFLOWS_DIR, file), 'utf8')) as Workflow;

// D-14: the workflows live in git, so the files must hold no data and no
// secrets, and must not point at nodes that are not there
describe('n8n workflows in git (D-14)', async () => {
  const files = (await readdir(WORKFLOWS_DIR)).filter((f) =>
    f.endsWith('.json'),
  );

  it('has workflows to check', () => {
    expect(files).toContain('bind-edrpou.json');
  });

  describe.each(files)('%s', (file) => {
    it('has no pinned data, instance id or credential id', async () => {
      const workflow = await load(file);
      expect(workflow.pinData ?? {}).toEqual({});
      // a workflow without `meta` has no instance id either
      expect(workflow.meta ?? {}).not.toHaveProperty('instanceId');
      for (const node of workflow.nodes) {
        for (const credential of Object.values(node.credentials ?? {})) {
          expect(credential).not.toHaveProperty('id');
        }
      }
    });

    // D-87: the same check as `npm run n8n:check` in CI
    it('has no link of a sheet, chat, phone, mail or token', async () => {
      const workflow = (await load(file)) as unknown as Clean;
      expect(findLeaks(workflow)).toEqual([]);
    });

    it('connects only nodes that exist', async () => {
      const workflow = await load(file);
      const names = new Set(workflow.nodes.map((node) => node.name));
      expect(names.size).toBe(workflow.nodes.length);
      for (const [from, outputs] of Object.entries(workflow.connections)) {
        expect(names).toContain(from);
        for (const branch of outputs['main'] ?? []) {
          for (const link of branch ?? []) expect(names).toContain(link.node);
        }
      }
    });
  });
});

// The owner wants every ticket to carry an EDRPOU. The handler takes it from
// the CRM by the phone, never from a model (D-62, D-76).
describe('bind-edrpou.json', () => {
  const TICKETS_NODE = 'Звернення без ЄДРПОУ';

  const pick = async (
    ticket: { id: number },
    companies: unknown,
  ): Promise<{ json: Record<string, unknown> }> => {
    const workflow = await load('bind-edrpou.json');
    const node = workflow.nodes.find((n) => n.name === 'Обрати компанію');
    const jsCode = node?.parameters['jsCode'] as string;
    // the code of the node is a function body: n8n runs it the same way
    return runInNewContext(`(function () {\n${jsCode}\n})()`, {
      $json: { companies },
      $: (name: string) => {
        expect(name).toBe(TICKETS_NODE);
        return { item: { json: ticket } };
      },
    }) as { json: Record<string, unknown> };
  };

  it('asks for the tickets without a code of the last seven days', async () => {
    const workflow = await load('bind-edrpou.json');
    const node = workflow.nodes.find((n) => n.name === TICKETS_NODE);
    expect(JSON.stringify(node?.parameters)).toContain('withoutEdrpou');
    expect(JSON.stringify(node?.parameters)).toContain('days: 7');
  });

  it('takes the only company with a code', async () => {
    const result = await pick({ id: 7 }, [
      { title: ' Тест ТОВ ', edrpou: '12345678' },
    ]);

    expect(result.json).toEqual({
      id: 7,
      skip: false,
      body: { edrpou: '12345678', companyTitle: 'Тест ТОВ' },
    });
  });

  it('takes the first company that has a code when there are several', async () => {
    const result = await pick({ id: 7 }, [
      { title: 'Без коду', edrpou: null },
      { title: 'Перша', edrpou: '12345678' },
      { title: 'Друга', edrpou: '87654321' },
    ]);

    expect(result.json).toMatchObject({
      skip: false,
      body: { edrpou: '12345678', companyTitle: 'Перша' },
    });
  });

  it('skips a ticket when no company has a code', async () => {
    expect(
      (await pick({ id: 7 }, [{ title: 'x', edrpou: null }])).json,
    ).toEqual({ id: 7, skip: true });
    expect((await pick({ id: 7 }, [])).json).toEqual({ id: 7, skip: true });
  });

  it('marks a failed lookup, so it is not taken for "no company"', async () => {
    expect((await pick({ id: 7 }, undefined)).json).toEqual({
      id: 7,
      skip: true,
      failed: true,
    });
  });

  it('writes the code only into a ticket that still has none, one lookup a second', async () => {
    const workflow = await load('bind-edrpou.json');
    const write = workflow.nodes.find(
      (n) => n.name === 'Записати ЄДРПОУ у звернення',
    );
    const lookup = workflow.nodes.find(
      (n) => n.name === 'Компанії за телефоном',
    );
    expect(JSON.stringify(write?.parameters)).toContain('ifNoEdrpou');
    expect(lookup?.parameters['options']).toEqual({
      // n8n leaves out `batchInterval`: its default is 1000 ms, one a second
      batching: { batch: { batchSize: 1 } },
    });
  });

  it('leaves out an empty title and cuts a long one to the limit of the API', async () => {
    const empty = await pick({ id: 7 }, [{ title: '  ', edrpou: '12345678' }]);
    const long = await pick({ id: 7 }, [
      { title: 'x'.repeat(400), edrpou: '12345678' },
    ]);

    expect(empty.json['body']).toEqual({ edrpou: '12345678' });
    expect(
      (long.json['body'] as { companyTitle: string }).companyTitle,
    ).toHaveLength(300);
  });
});

// D-80: the notes of closed tickets go to the CRM through the gateway, two
// hours after the ticket was closed (the owner has time to create the card of
// a new lead), and the ticket is marked written only when no card failed
describe('crm-notes.json', () => {
  const HOUR = 3_600_000;
  const NOW = Date.parse('2026-12-28T12:00:00Z');
  const START = '2026-12-24T00:00:00.000Z';

  const code = async (name: string): Promise<string> => {
    const workflow = await load('crm-notes.json');
    const node = workflow.nodes.find((n) => n.name === name);
    return node?.parameters['jsCode'] as string;
  };
  const closedAgo = (hours: number) =>
    new Date(NOW - hours * HOUR).toISOString();
  const ticket = (extra: Record<string, unknown> = {}) => ({
    id: 7,
    contact: '380000000001',
    summary: 'Суть звернення',
    edrpou: '12345678',
    closedAt: closedAgo(3),
    updatedAt: '2026-12-28T08:30:00.000Z',
    crmNotes: [],
    ...extra,
  });
  // the markup the editor of Uspacy gives a note: a tab is kept by pre-wrap
  const span = (text: string) =>
    `<span style="white-space: pre-wrap;">${text}</span>`;
  const note = (phone: string | null, text: string) =>
    `<p class="PlaygroundEditorTheme__paragraph" dir="ltr">${[
      ...(phone ? [span(phone)] : []),
      span(text),
    ].join(span('\t'))}</p>`;
  const messageOf = (items: { json: Record<string, unknown> }[]): string =>
    (items[0]!.json['body'] as { message: string }).message;
  const ready = async (tickets: unknown[], start = START) => {
    const jsCode = (await code('Готові до запису')).replace(
      'REPLACE_WITH_START_DATE',
      start,
    );
    return runInNewContext(`(function () {\n${jsCode}\n})()`, {
      $now: { toMillis: () => NOW },
      $input: { all: () => tickets.map((json) => ({ json })) },
    }) as { json: Record<string, unknown> }[];
  };
  const result = async (sync: unknown, closedHoursAgo = 3) => {
    const jsCode = await code('Результат запису');
    return runInNewContext(`(function () {\n${jsCode}\n})()`, {
      $now: { toMillis: () => NOW },
      $json: sync,
      $: (name: string) => {
        expect(name).toBe('Готові до запису');
        return {
          item: {
            json: {
              id: 7,
              updatedAt: '2026-12-28T08:30:00.000Z',
              closedAt: closedAgo(closedHoursAgo),
            },
          },
        };
      },
    }) as { json: Record<string, unknown> };
  };

  it('takes a ticket with a code that was closed within the last seven days', async () => {
    const [item] = await ready([
      ticket({
        crmNotes: [{ entity: 'contacts', entityId: 5, noteId: 90 }],
      }),
    ]);

    expect(item?.json).toEqual({
      id: 7,
      updatedAt: '2026-12-28T08:30:00.000Z',
      closedAt: closedAgo(3),
      body: {
        edrpou: '12345678',
        phone: '380000000001',
        message: note('380000000001', 'Суть звернення'),
        existing: [{ entity: 'contacts', entity_id: 5, note_id: 90 }],
      },
    });
  });

  it.each([
    ['closed more than seven days ago', { closedAt: closedAgo(24 * 8) }],
    ['closed before the start date', { closedAt: '2026-12-23T10:00:00.000Z' }],
    ['without a code', { edrpou: null }],
    ['without a close time', { closedAt: null }],
  ])('leaves out a ticket %s', async (_case, extra) => {
    expect(await ready([ticket(extra)])).toEqual([]);
  });

  it('writes the phone, a tab and the note in the markup of the editor of Uspacy', async () => {
    const items = await ready([ticket()]);

    expect(messageOf(items)).toBe(
      '<p class="PlaygroundEditorTheme__paragraph" dir="ltr"><span style="white-space: pre-wrap;">380000000001</span><span style="white-space: pre-wrap;">\t</span><span style="white-space: pre-wrap;">Суть звернення</span></p>',
    );
  });

  it('escapes the markup of the text of the note and keeps its line breaks', async () => {
    const items = await ready([
      ticket({ summary: 'a < b & c > d\nдругий рядок' }),
    ]);

    expect(messageOf(items)).toContain(
      span('a &lt; b &amp; c &gt; d\nдругий рядок'),
    );
  });

  it('leaves the phone out of the note when it is not twelve digits', async () => {
    const items = await ready([ticket({ contact: '0501234567' })]);

    expect(messageOf(items)).toBe(note(null, 'Суть звернення'));
  });

  it('sends the phone only when it is twelve digits, the code alone otherwise', async () => {
    const items = await ready([
      ticket({ contact: '0501234567' }),
      ticket({ id: 8, contact: '' }),
    ]);

    expect(items.map((i) => i.json['body'])).toEqual([
      expect.not.objectContaining({ phone: expect.anything() }),
      expect.not.objectContaining({ phone: expect.anything() }),
    ]);
  });

  it('takes at most twenty tickets a run, so a run ends before the next one starts', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ticket({ id: i + 1 }));

    expect(await ready(many)).toHaveLength(20);
  });

  // D-82: no delay after the closing: the code gives the order (no code, no note)
  // and a card that is not there yet holds the ticket for a day
  it('takes a ticket at once, as soon as it is closed', async () => {
    const items = await ready([ticket({ closedAt: closedAgo(0.01) })]);

    expect(items).toHaveLength(1);
  });

  it('writes nothing until the start date is set', async () => {
    expect(await ready([ticket()], 'REPLACE_WITH_START_DATE')).toEqual([]);
  });

  it('marks the ticket written, with the updatedAt it read, when every card got its note', async () => {
    const out = await result({
      result: 'written',
      notes: [
        { target: { entity: 'contacts', id: 5, by: 'phone' }, note_id: 90 },
        { target: { entity: 'companies', id: 41, by: 'edrpou' }, note_id: 91 },
      ],
      failed: [],
      missing: [],
    });

    expect(out.json).toEqual({
      id: 7,
      skip: false,
      body: {
        notes: [
          { entity: 'contacts', entityId: 5, noteId: 90 },
          { entity: 'companies', entityId: 41, noteId: 91 },
        ],
        syncedAt: '2026-12-28T08:30:00.000Z',
      },
    });
  });

  it('keeps the ticket pending for a day while a requisite found no card, then marks it', async () => {
    const answer = {
      result: 'written',
      notes: [
        { target: { entity: 'companies', id: 41, by: 'edrpou' }, note_id: 91 },
      ],
      failed: [],
      missing: ['phone'],
    };

    expect((await result(answer, 3)).json['body']).not.toHaveProperty(
      'syncedAt',
    );
    expect((await result(answer, 25)).json['body']).toHaveProperty('syncedAt');
  });

  it('stores the notes but keeps the ticket pending when a card failed', async () => {
    const out = await result({
      result: 'written',
      notes: [
        { target: { entity: 'contacts', id: 5, by: 'phone' }, note_id: 90 },
      ],
      failed: [{ entity: 'companies', id: 41, by: 'edrpou' }],
      missing: [],
    });

    expect(out.json).toEqual({
      id: 7,
      skip: false,
      body: { notes: [{ entity: 'contacts', entityId: 5, noteId: 90 }] },
    });
  });

  it.each([
    ['no card was found', { result: 'not_found', notes: [], failed: [] }],
    ['the gateway failed', { error: 'x' }],
    ['the answer is not a list of notes', {}],
  ])('stores nothing when %s', async (_case, sync) => {
    expect((await result(sync)).json).toEqual({ id: 7, skip: true });
  });

  it('writes one ticket a second', async () => {
    const workflow = await load('crm-notes.json');
    const node = workflow.nodes.find((n) => n.name === 'Записати нотатки');
    expect(node?.parameters['options']).toEqual({
      // n8n leaves out `batchInterval`: its default is 1000 ms, one a second
      batching: { batch: { batchSize: 1 } },
    });
  });
});

// N8N-1: any workflow that fails tells the owner in Telegram. The message
// holds names and a short error only: the data of the execution has phones.
describe('error-to-telegram.json', () => {
  const FILE = 'error-to-telegram.json';

  const send = async (failure: unknown): Promise<string> => {
    const workflow = await load(FILE);
    const node = workflow.nodes.find((n) => n.name === 'Текст сповіщення');
    const jsCode = node?.parameters['jsCode'] as string;
    const out = runInNewContext(`(function () {\n${jsCode}\n})()`, {
      $input: { first: () => ({ json: failure }) },
    }) as Array<{ json: { text: string } }>;
    expect(out).toHaveLength(1);
    return out[0]!.json.text;
  };

  const failure = {
    workflow: { id: 'w1', name: 'Нотатки звернень → CRM' },
    execution: {
      id: '77',
      url: 'http://localhost:5678/workflow/w1/executions/77',
      lastNodeExecuted: 'Записати нотатки',
      error: { message: 'Request failed with status code 502', stack: 'at x' },
    },
  };

  it('starts from the error trigger and ends in a Telegram message', async () => {
    const workflow = await load(FILE);
    expect(workflow.nodes.map((n) => n.type)).toEqual([
      'n8n-nodes-base.errorTrigger',
      'n8n-nodes-base.code',
      'n8n-nodes-base.telegram',
    ]);
    expect(Object.keys(workflow.connections)).toEqual([
      workflow.nodes[0]!.name,
      workflow.nodes[1]!.name,
    ]);
  });

  it('sends plain text without the mark of n8n, to a chat set on import', async () => {
    const workflow = await load(FILE);
    const telegram = workflow.nodes.find(
      (n) => n.type === 'n8n-nodes-base.telegram',
    );
    expect(telegram?.parameters['chatId']).toBe('REPLACE_WITH_CHAT_ID');
    expect(telegram?.parameters['text']).toBe('={{ $json.text }}');
    // no parse_mode: a name or an error with a special character cannot break it
    expect(telegram?.parameters['additionalFields']).toEqual({
      appendAttribution: false,
    });
    expect(telegram?.credentials).toEqual({
      telegramApi: { name: 'Telegram account' },
    });
  });

  // one bot serves several projects: the first line tells which one
  it('starts with the id of the service and says what happened', async () => {
    const text = await send(failure);

    expect(text.split('\n')[0]).toBe('[support-copilot] Збій у n8n');
    expect(text).toContain('Workflow «Нотатки звернень → CRM» зупинився');
    expect(text).toContain('на кроці «Записати нотатки»');
  });

  it('names the workflow, the node, the error and the execution', async () => {
    const text = await send(failure);

    expect(text).toContain('Нотатки звернень → CRM');
    expect(text).toContain('Записати нотатки');
    expect(text).toContain('Request failed with status code 502');
    expect(text).toContain('http://localhost:5678/workflow/w1/executions/77');
  });

  it('leaves out the stack and masks a long number of the error, a phone', async () => {
    const text = await send({
      ...failure,
      execution: {
        ...failure.execution,
        error: { message: 'no card for 380000000001', stack: 'at secret' },
      },
    });

    expect(text).not.toContain('at secret');
    expect(text).not.toContain('380000000001');
    expect(text).toContain('no card for …');
  });

  it('cuts a long error, so one message stays short', async () => {
    const text = await send({
      ...failure,
      execution: {
        ...failure.execution,
        error: { message: 'x'.repeat(1000) },
      },
    });

    expect(text.length).toBeLessThan(600);
  });

  it('still sends something when the error has no execution', async () => {
    const text = await send({ workflow: { name: 'Тест' } });

    expect(text).toContain('Тест');
  });
});

// N8N-2: the services answer /health, the owner is told only when a state
// changes (up, degraded, down), never on every run.
describe('monitor-health.json', () => {
  const FILE = 'monitor-health.json';

  const gateway = (body: unknown, statusCode = 503) => ({
    json: { statusCode, body },
  });
  const journalUp = {
    json: { statusCode: 200, body: { status: 'ok', db: 'up', whisper: 'up' } },
  };
  const gatewayUp = { json: { statusCode: 200, body: { status: 'ok' } } };
  const noAnswer = { json: { error: { message: 'connect ECONNREFUSED' } } };

  const nodeOf = async (name: string) => {
    const workflow = await load(FILE);
    return workflow.nodes.find((n) => n.name === name);
  };

  // a run of the node "Зміни стану": the results go in the order of the list
  const check = async (
    results: unknown[],
    stored: Record<string, unknown> = {},
  ): Promise<{ texts: string[]; stored: Record<string, unknown> }> => {
    const services = (
      runInNewContext(
        `(function () {\n${(await nodeOf('Сервіси'))?.parameters['jsCode'] as string}\n})()`,
        {},
      ) as Array<{ json: { name: string } }>
    ).map((item) => item.json);
    const staticData: Record<string, unknown> = { health: stored };
    const out = runInNewContext(
      `(function () {\n${(await nodeOf('Зміни стану'))?.parameters['jsCode'] as string}\n})()`,
      {
        $input: { all: () => results },
        $: (name: string) => {
          expect(name).toBe('Сервіси');
          return { all: () => services.map((json) => ({ json })) };
        },
        $getWorkflowStaticData: () => staticData,
      },
    ) as Array<{ json: { text: string } }>;
    return {
      texts: out.map((item) => item.json.text),
      stored: staticData['health'] as Record<string, unknown>,
    };
  };

  it('asks both services every five minutes and tells Telegram on a change', async () => {
    const workflow = await load(FILE);
    expect(workflow.nodes.map((n) => n.type)).toEqual([
      'n8n-nodes-base.scheduleTrigger',
      'n8n-nodes-base.code',
      'n8n-nodes-base.httpRequest',
      'n8n-nodes-base.code',
      'n8n-nodes-base.telegram',
    ]);
    const schedule = workflow.nodes[0]!;
    // n8n leaves out a value that is its default: `minutesInterval` is 5 by default
    expect(JSON.stringify(schedule.parameters)).toContain('"field":"minutes"');
    expect(JSON.stringify(schedule.parameters)).not.toContain(
      'minutesInterval',
    );
    const urls = (
      runInNewContext(
        `(function () {\n${workflow.nodes[1]!.parameters['jsCode'] as string}\n})()`,
        {},
      ) as Array<{ json: { name: string; url: string } }>
    ).map((item) => item.json);
    expect(urls).toEqual([
      { name: 'call-journal', url: 'http://call-journal:3000/health' },
      { name: 'uspacy-gateway', url: 'http://uspacy-gateway:3001/health' },
    ]);
  });

  it('waits five seconds, takes any status as an answer and goes on when there is none', async () => {
    const http = await nodeOf('Опитати /health');
    expect(http?.parameters['url']).toBe('={{ $json.url }}');
    expect(http?.parameters['options']).toEqual({
      timeout: 5000,
      response: { response: { fullResponse: true, neverError: true } },
    });
    expect((http as unknown as { onError: string }).onError).toBe(
      'continueRegularOutput',
    );
    // the health routes are open: no key is sent
    expect(http?.credentials).toBeUndefined();
  });

  it('is silent while everything is up, and remembers it', async () => {
    const run = await check([journalUp, gatewayUp]);

    expect(run.texts).toEqual([]);
    expect(Object.keys(run.stored)).toEqual(['call-journal', 'uspacy-gateway']);
  });

  it('tells once that a service is down, with the id of the project', async () => {
    const first = await check([noAnswer, gatewayUp]);

    expect(first.texts).toHaveLength(1);
    expect(first.texts[0]).toMatch(
      /^\[support-copilot\] Сервіс «call-journal» не працює: немає відповіді/,
    );

    const again = await check([noAnswer, gatewayUp], first.stored);
    expect(again.texts).toEqual([]);
  });

  it('says the database when call-journal answers 503', async () => {
    const run = await check([
      gateway({ status: 'error', db: 'down', whisper: 'disabled' }),
      gatewayUp,
    ]);

    expect(run.texts[0]).toContain('база даних недоступна');
  });

  it('tells apart a Uspacy outage and a password the gateway needs changed', async () => {
    const down = await check([journalUp, gateway({ status: 'unavailable' })]);
    const auth = await check([journalUp, gateway({ status: 'auth_failed' })]);

    expect(down.texts[0]).toContain('Uspacy недоступний');
    expect(auth.texts[0]).toContain('потрібна дія');
  });

  it('tells again when the cause changes, not when it stays', async () => {
    const first = await check([journalUp, gateway({ status: 'unavailable' })]);
    const next = await check(
      [journalUp, gateway({ status: 'auth_failed' })],
      first.stored,
    );

    expect(next.texts).toHaveLength(1);
    expect(next.texts[0]).toContain('потрібна дія');
  });

  it('tells once that a service is back', async () => {
    const down = await check([noAnswer, gatewayUp]);
    const back = await check([journalUp, gatewayUp], down.stored);

    expect(back.texts).toHaveLength(1);
    expect(back.texts[0]).toContain('відновився');
    expect((await check([journalUp, gatewayUp], back.stored)).texts).toEqual(
      [],
    );
  });

  it('calls Whisper down a degraded service, not a dead one', async () => {
    const degraded = {
      json: {
        statusCode: 200,
        body: { status: 'ok', db: 'up', whisper: 'down' },
      },
    };
    const first = await check([degraded, gatewayUp]);

    expect(first.texts[0]).toContain('працює з обмеженням');
    expect((await check([degraded, gatewayUp], first.stored)).texts).toEqual(
      [],
    );
    const back = await check([journalUp, gatewayUp], first.stored);
    expect(back.texts[0]).toContain('відновився');
  });

  it('writes one message for each service that changed', async () => {
    const run = await check([noAnswer, noAnswer]);

    expect(run.texts).toHaveLength(2);
  });

  it('holds no address and no error text in the message', async () => {
    const run = await check([
      { json: { error: { message: 'getaddrinfo secret-host 380000000001' } } },
      gatewayUp,
    ]);

    expect(run.texts[0]).not.toContain('secret-host');
    expect(run.texts[0]).not.toContain('380000000001');
  });
});

// D-86, N8N-3: the owner is told when the queue does not move: a call failed,
// hangs, or waits too long. Only ids, counts and the safe reason (the same text
// the call keeps in `calls.error`) go into a message.
describe('monitor-queue.json', () => {
  const FILE = 'monitor-queue.json';
  const NOW = new Date('2026-01-15T12:00:00Z');

  const nodeOf = async (name: string) =>
    (await load(FILE)).nodes.find((n) => n.name === name);

  const queue = (override: Record<string, unknown> = {}) => ({
    json: {
      statusCode: 200,
      body: {
        counts: {},
        waiting: { due: 0, resting: 0, oldestDueAt: null },
        stale: 0,
        failedLast24h: 0,
        attention: [],
        ...override,
      },
    },
  });
  const failed = (id: number, detail: string | null = 'invalid answer') => ({
    id,
    status: 'FAILED',
    since: '2026-01-15T11:00:00.000Z',
    detail,
  });
  const waiting = (due: number, minutesAgo: number) =>
    queue({
      waiting: {
        due,
        resting: 0,
        oldestDueAt: new Date(
          NOW.getTime() - minutesAgo * 60_000,
        ).toISOString(),
      },
    });

  // one run of the node "Зміни стану" at NOW; `stored` is the static data
  const check = async (
    answer: unknown,
    stored?: Record<string, unknown>,
  ): Promise<{ texts: string[]; stored: Record<string, unknown> }> => {
    const staticData: Record<string, unknown> = { queue: stored };
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args: unknown[]) {
        super(...((args.length ? args : [NOW.getTime()]) as [number]));
      }
      static override now() {
        return NOW.getTime();
      }
    }
    const out = runInNewContext(
      `(function () {\n${(await nodeOf('Зміни стану'))?.parameters['jsCode'] as string}\n})()`,
      {
        $input: { first: () => answer },
        $getWorkflowStaticData: () => staticData,
        Date: FixedDate,
      },
    ) as Array<{ json: { text: string } }>;
    return {
      texts: out.map((item) => item.json.text),
      stored: staticData['queue'] as Record<string, unknown>,
    };
  };

  it('asks the queue every ten minutes with the key of call-journal and tells Telegram', async () => {
    const workflow = await load(FILE);
    expect(workflow.nodes.map((n) => n.type)).toEqual([
      'n8n-nodes-base.scheduleTrigger',
      'n8n-nodes-base.httpRequest',
      'n8n-nodes-base.code',
      'n8n-nodes-base.telegram',
    ]);
    expect(JSON.stringify(workflow.nodes[0]!.parameters)).toContain(
      '"minutesInterval":10',
    );
    const http = workflow.nodes[1]!;
    expect(http.parameters['url']).toBe('http://call-journal:3000/api/queue');
    expect(http.parameters['genericAuthType']).toBe('httpHeaderAuth');
    expect(http.credentials).toEqual({
      httpHeaderAuth: { name: 'Header Auth account CallJournal' },
    });
    expect(http.parameters['options']).toEqual({
      timeout: 10000,
      response: { response: { fullResponse: true, neverError: true } },
    });
    expect((http as unknown as { onError: string }).onError).toBe(
      'continueRegularOutput',
    );
    expect(workflow.settings?.['saveDataSuccessExecution']).toBe('none');
    // the chat is set on import, as in the other workflows
    expect(workflow.nodes[3]!.parameters['chatId']).toBe(
      'REPLACE_WITH_CHAT_ID',
    );
  });

  it('is silent while the queue moves', async () => {
    const run = await check(waiting(2, 5));

    expect(run.texts).toEqual([]);
  });

  it('tells about a failed call once, with its id and the reason', async () => {
    const answer = queue({ failedLast24h: 1, attention: [failed(7)] });

    const first = await check(answer);
    const again = await check(answer, first.stored);

    expect(first.texts).toHaveLength(1);
    expect(first.texts[0]).toMatch(/^\[support-copilot\] /);
    expect(first.texts[0]).toContain('7');
    expect(first.texts[0]).toContain('invalid answer');
    expect(again.texts).toEqual([]);
  });

  it('tells about a new failed call, not about the old one again', async () => {
    const first = await check(
      queue({ failedLast24h: 1, attention: [failed(7)] }),
    );

    const next = await check(
      queue({ failedLast24h: 2, attention: [failed(7), failed(9, null)] }),
      first.stored,
    );

    expect(next.texts).toHaveLength(1);
    expect(next.texts[0]).toContain('9');
    expect(next.texts[0]).not.toContain('invalid answer');
  });

  it('masks a long number in the reason: it could be a phone', async () => {
    const run = await check(
      queue({
        failedLast24h: 1,
        attention: [failed(7, 'odd answer for 380000000001')],
      }),
    );

    expect(run.texts[0]).not.toContain('380000000001');
  });

  it('puts all the new failed calls of a run into one message', async () => {
    const run = await check(
      queue({ failedLast24h: 3, attention: [failed(1), failed(2), failed(3)] }),
    );

    expect(run.texts).toHaveLength(1);
  });

  it('tells once that calls hang, and once that they do not', async () => {
    const hung = queue({
      stale: 2,
      attention: [
        {
          id: 4,
          status: 'SUMMARIZING',
          since: '2026-01-15T11:00:00.000Z',
          detail: null,
        },
      ],
    });

    const first = await check(hung);
    const again = await check(hung, first.stored);
    const back = await check(queue(), again.stored);
    const quiet = await check(queue(), back.stored);

    expect(first.texts).toHaveLength(1);
    expect(first.texts[0]).toContain('2');
    expect(again.texts).toEqual([]);
    expect(back.texts).toHaveLength(1);
    expect(quiet.texts).toEqual([]);
  });

  it('tells that the queue stands when a call waits for over half an hour', async () => {
    const stands = await check(waiting(3, 45));
    const sameStill = await check(waiting(4, 60), stands.stored);
    const moves = await check(waiting(1, 2), sameStill.stored);

    expect(stands.texts).toHaveLength(1);
    expect(stands.texts[0]).toContain('3');
    expect(stands.texts[0]).toContain('45');
    expect(sameStill.texts).toEqual([]);
    expect(moves.texts).toHaveLength(1);
  });

  it('does not call a wait of half an hour a stand', async () => {
    expect((await check(waiting(1, 30))).texts).toEqual([]);
    expect((await check(waiting(1, 31))).texts).toHaveLength(1);
  });

  it('tells once that the key is rejected, and says nothing about a service that is down', async () => {
    const rejected = {
      json: { statusCode: 401, body: { error: 'unauthorized' } },
    };
    const noAnswer = { json: { error: { message: 'connect ECONNREFUSED' } } };

    const first = await check(rejected);
    const again = await check(rejected, first.stored);
    const down = await check(noAnswer, again.stored);

    expect(first.texts).toHaveLength(1);
    expect(first.texts[0]).toContain('ключ');
    expect(again.texts).toEqual([]);
    // monitor-health tells that call-journal is down; no second message here
    expect(down.texts).toEqual([]);
  });

  it('keeps what it knew while the service does not answer', async () => {
    const stands = await check(waiting(3, 45));

    const down = await check(
      { json: { error: { message: 'timeout' } } },
      stands.stored,
    );
    const back = await check(waiting(3, 47), down.stored);

    expect(down.texts).toEqual([]);
    expect(back.texts).toEqual([]);
  });

  it('remembers at most the last 200 failed calls', async () => {
    const many = Array.from({ length: 20 }, (_, i) => failed(i + 1));
    let stored: Record<string, unknown> | undefined;
    for (let round = 0; round < 12; round++) {
      const attention = many.map((c) => ({ ...c, id: c.id + round * 20 }));
      stored = (await check(queue({ failedLast24h: 20, attention }), stored))
        .stored;
    }

    expect(((stored?.['failed'] ?? []) as number[]).length).toBeLessThanOrEqual(
      200,
    );
  });
});

// D-88: the owner gives the id of a ticket and gets the text for an AI
describe('ticket-context.json', () => {
  const FILE = 'ticket-context.json';
  const nodeOf = async (name: string) =>
    (await load(FILE)).nodes.find((n) => n.name === name);
  const run = async (name: string, input: unknown) =>
    runInNewContext(
      `(function () {\n${(await nodeOf(name))?.parameters['jsCode'] as string}\n})()`,
      { $input: { first: () => ({ json: input }) } },
    ) as Array<{ json: Record<string, unknown> }>;

  it('is a webhook that answers through the last node, and reads the ticket from call-journal with the key', async () => {
    const workflow = await load(FILE);

    const hook = await nodeOf('Запит з id');
    expect(hook?.type).toBe('n8n-nodes-base.webhook');
    expect(hook?.parameters).toMatchObject({
      httpMethod: 'GET',
      path: 'ticket-context',
      responseMode: 'responseNode',
    });
    const http = await nodeOf('Звернення з дзвінками');
    expect(http?.parameters['genericAuthType']).toBe('httpHeaderAuth');
    expect(http?.credentials).toEqual({
      httpHeaderAuth: { name: 'Header Auth account CallJournal' },
    });
    expect(http?.parameters['options']).toEqual({
      response: {
        response: {
          fullResponse: true,
          neverError: true,
          responseFormat: 'text',
        },
      },
      timeout: 30000,
    });
    expect((await nodeOf('Віддати текст'))?.type).toBe(
      'n8n-nodes-base.respondToWebhook',
    );
    // a transcript must not stay in the execution history of n8n
    expect(workflow.settings?.['saveDataSuccessExecution']).toBe('none');
    expect(workflow.settings?.['saveDataErrorExecution']).toBe('none');
  });

  it('asks for the text with the phone hidden, and for the whole phone only on request', async () => {
    const [masked] = await run('Перевірка id', { query: { id: '12' } });
    expect(masked!.json).toEqual({
      valid: true,
      url: 'http://call-journal:3000/api/tickets/12/context?format=markdown&phone=masked',
    });

    const [full] = await run('Перевірка id', {
      query: { id: '12', phone: 'full' },
    });
    expect(full!.json['url']).toMatch(/&phone=full$/);

    const [other] = await run('Перевірка id', {
      query: { id: '12', phone: 'anything' },
    });
    expect(other!.json['url']).toMatch(/&phone=masked$/);
  });

  it.each([
    undefined,
    '',
    'abc',
    '0',
    '01',
    '1e3',
    '1.5',
    '12/../x',
    '12?x=1',
    '12345678901',
  ])('takes %j for no id and builds no address', async (id) => {
    const [out] = await run('Перевірка id', { query: { id } });

    expect(out!.json['valid']).toBe(false);
    expect(out!.json).not.toHaveProperty('url');
    expect(out!.json['text']).toMatch(/\?id=12/);
  });

  it('gives the text as it is, and says plainly why there is none', async () => {
    const answer = async (json: Record<string, unknown>) =>
      (await run('Відповідь', json))[0]!.json;

    expect(await answer({ statusCode: 200, body: '# Звернення №1' })).toEqual({
      text: '# Звернення №1',
      code: 200,
    });
    // n8n may put the text in `data` of the body or of the item
    expect(
      await answer({ statusCode: 200, body: { data: '# Текст' } }),
    ).toEqual({
      text: '# Текст',
      code: 200,
    });
    expect(await answer({ statusCode: 200, data: '# Текст' })).toEqual({
      text: '# Текст',
      code: 200,
    });
    expect(await answer({ valid: false, text: 'Вкажіть id' })).toEqual({
      text: 'Вкажіть id',
      code: 400,
    });
    expect(
      await answer({ statusCode: 404, body: '{"error":"not found"}' }),
    ).toEqual({
      text: 'Звернення не знайдено',
      code: 404,
    });
    expect((await answer({ statusCode: 401 }))['text']).toMatch(
      /Header Auth account CallJournal/,
    );
    expect(await answer({ statusCode: 503, body: 'x' })).toMatchObject({
      code: 502,
    });
    expect(await answer({ error: 'down' })).toMatchObject({ code: 502 });
  });

  it('names the fields of an answer it does not understand, never a value', async () => {
    const [out] = await run('Відповідь', {
      statusCode: 200,
      body: { secret: 'Розмова 380000000001' },
    });

    expect(out!.json['code']).toBe(502);
    expect(out!.json['text']).toMatch(/поля: statusCode, body; body: object/);
    expect(JSON.stringify(out!.json)).not.toContain('380000000001');
    expect(JSON.stringify(out!.json)).not.toContain('Розмова');
  });

  it('never repeats a body it does not know', async () => {
    const [out] = await run('Відповідь', {
      statusCode: 500,
      body: 'secret 380000000001',
    });

    expect(JSON.stringify(out!.json)).not.toContain('380000000001');
  });
});
