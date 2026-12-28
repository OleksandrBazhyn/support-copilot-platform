import {
  findLeaks,
  restoreWorkflow,
  sameWorkflow,
  sanitizeWorkflow,
  slug,
  type Locals,
  type Workflow,
} from '../../../infra/n8n/sanitize.mjs';

// fixtures only: the ids and the links below are made up
const SHEET =
  'https://docs.google.com/spreadsheets/d/FAKEsheetID0123456789abcdefghijklmnop/edit?usp=sharing';
const SHEET_ID = 'FAKEsheetID0123456789abcdefghijklmnop';
const OTHER =
  'https://docs.google.com/spreadsheets/d/OTHERsheetID0123456789abcdefghijklmn/edit';

const locals: Locals = {
  REPLACE_WITH_SPREADSHEET_URL: SHEET,
  REPLACE_WITH_CHAT_ID: '-1001234567890',
  REPLACE_WITH_RESPONSIBLE: 'Прізвище',
};

const raw = (): Workflow => ({
  id: 'AbC123xyz',
  name: 'Тест',
  active: true,
  versionId: '5b3c1d3e-1111-2222-3333-444444444444',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-24T10:00:00.000Z',
  shared: [{ role: 'workflow:owner' }],
  triggerCount: 1,
  nodes: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Таблиця',
      type: 'n8n-nodes-base.googleSheets',
      position: [0, 0],
      parameters: {
        documentId: { __rl: true, value: SHEET, mode: 'url' },
        columns: { value: { Відповідальний: 'Прізвище' } },
      },
      credentials: {
        googleSheetsOAuth2Api: {
          id: 'cred-secret-id-1',
          name: 'Google Sheets account',
        },
      },
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Telegram',
      type: 'n8n-nodes-base.telegram',
      position: [200, 0],
      parameters: { chatId: '-1001234567890', text: '={{ $json.text }}' },
      credentials: {
        telegramApi: { id: 'cred-secret-id-2', name: 'Telegram account' },
      },
    },
  ],
  connections: {
    Таблиця: { main: [[{ node: 'Telegram', type: 'main', index: 0 }]] },
  },
  pinData: { Таблиця: [{ json: { phone: '380000000001' } }] },
  settings: { executionOrder: 'v1', timezone: 'Europe/Kyiv' },
  meta: { templateCredsSetupCompleted: true, instanceId: 'deadbeef'.repeat(8) },
  tags: [],
});

describe('sanitizeWorkflow (D-87)', () => {
  it('keeps the workflow id and the active flag, so an import updates and publishes', () => {
    const clean = sanitizeWorkflow(raw(), locals);

    expect(clean.id).toBe('AbC123xyz');
    expect(clean.active).toBe(true);
  });

  it('drops what belongs to the instance: versions, dates, owners, counters', () => {
    const clean = sanitizeWorkflow(raw(), locals);

    for (const key of [
      'versionId',
      'createdAt',
      'updatedAt',
      'shared',
      'triggerCount',
    ]) {
      expect(clean).not.toHaveProperty(key);
    }
  });

  it('drops the pinned data and the instance id', () => {
    const clean = sanitizeWorkflow(raw(), locals);

    expect(clean.pinData).toEqual({});
    expect(clean.meta).toEqual({ templateCredsSetupCompleted: true });
  });

  it('keeps the name of a credential and drops its id', () => {
    const clean = sanitizeWorkflow(raw(), locals);

    expect(clean.nodes[0]?.credentials).toEqual({
      googleSheetsOAuth2Api: { name: 'Google Sheets account' },
    });
  });

  it('puts the placeholders in place of the real values', () => {
    const clean = sanitizeWorkflow(raw(), locals);
    const text = JSON.stringify(clean);

    expect(text).toContain('REPLACE_WITH_SPREADSHEET_URL');
    expect(text).toContain('REPLACE_WITH_CHAT_ID');
    expect(text).toContain('REPLACE_WITH_RESPONSIBLE');
    expect(text).not.toContain(SHEET_ID);
    expect(text).not.toContain('1001234567890');
    expect(text).not.toContain('Прізвище');
  });

  it('knows the same sheet under another link and as a bare id', () => {
    const workflow = raw();
    workflow.nodes[0]!.parameters = {
      documentId: { __rl: true, value: SHEET_ID, mode: 'id' },
      other: {
        documentId: {
          __rl: true,
          value: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`,
          mode: 'url',
        },
      },
    };

    const text = JSON.stringify(sanitizeWorkflow(workflow, locals));

    expect(text).not.toContain(SHEET_ID);
    expect(text.match(/REPLACE_WITH_SPREADSHEET_URL/g)).toHaveLength(2);
  });

  it('puts a placeholder in place of a value inside the code of a node', () => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = {
      chatId: 'REPLACE_WITH_CHAT_ID',
      jsCode: "const START = Date.parse('2026-12-23T00:00:00+02:00');",
    };
    const withDate = {
      ...locals,
      REPLACE_WITH_START_DATE: '2026-12-23T00:00:00+02:00',
    };

    const clean = sanitizeWorkflow(workflow, withDate);

    expect(clean.nodes[1]?.parameters['jsCode']).toBe(
      "const START = Date.parse('REPLACE_WITH_START_DATE');",
    );
    expect(
      restoreWorkflow(clean, withDate).workflow.nodes[1]?.parameters['jsCode'],
    ).toBe("const START = Date.parse('2026-12-23T00:00:00+02:00');");
  });

  it('does not touch a short value inside a longer text', () => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = {
      chatId: 'REPLACE_WITH_CHAT_ID',
      text: 'a short ab word',
    };

    const clean = sanitizeWorkflow(workflow, {
      ...locals,
      REPLACE_WITH_X: 'ab',
    });

    expect(clean.nodes[1]?.parameters['text']).toBe('a short ab word');
  });

  it('does not change its input', () => {
    const workflow = raw();
    const before = JSON.stringify(workflow);

    sanitizeWorkflow(workflow, locals);

    expect(JSON.stringify(workflow)).toBe(before);
  });

  it('keeps the address of a form (webhookId): a form is meant to be shared', () => {
    const workflow = raw();
    workflow.nodes[1]!.webhookId = 'zapys-na-kliuchi';

    const clean = sanitizeWorkflow(workflow, locals);

    expect(clean.nodes[1]?.webhookId).toBe('zapys-na-kliuchi');
    expect(findLeaks(clean)).toEqual([]);
  });
});

describe('findLeaks (D-87)', () => {
  const clean = () => sanitizeWorkflow(raw(), locals);

  it('finds nothing in a clean workflow', () => {
    expect(findLeaks(clean())).toEqual([]);
  });

  it('finds a sheet that is not in local.json, and does not quote it', () => {
    const workflow = raw();
    workflow.nodes[0]!.parameters = {
      documentId: { __rl: true, value: OTHER, mode: 'url' },
    };

    const leaks = findLeaks(sanitizeWorkflow(workflow, locals));

    expect(leaks).toHaveLength(1);
    expect(leaks[0]?.reason).toMatch(/Google/);
    expect(JSON.stringify(leaks)).not.toContain('OTHERsheetID');
  });

  it('finds a chat id that is not a placeholder', () => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = { chatId: '-1009999999999', text: 'x' };

    const leaks = findLeaks(sanitizeWorkflow(workflow, locals));

    expect(leaks.map((leak) => leak.path)).toContain(
      'nodes[1].parameters.chatId',
    );
    expect(JSON.stringify(leaks)).not.toContain('9999999999');
  });

  it('lets a chat id set by an expression pass', () => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = { chatId: '={{ $env.CHAT }}', text: 'x' };

    expect(findLeaks(sanitizeWorkflow(workflow, locals))).toEqual([]);
  });

  it.each([
    ['a phone', 'call 380000000001 now'],
    ['an e-mail', 'write to someone@example.com'],
    ['a token', 'Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCD'],
  ])('finds %s in a text', (_name, text) => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = { chatId: 'REPLACE_WITH_CHAT_ID', text };

    const leaks = findLeaks(sanitizeWorkflow(workflow, locals));

    expect(leaks).toHaveLength(1);
    expect(JSON.stringify(leaks)).not.toContain('380000000001');
    expect(JSON.stringify(leaks)).not.toContain('someone@');
    expect(JSON.stringify(leaks)).not.toContain('abcdefghijklmn');
  });

  it('does not take a long word without digits for a token (a class name in markup)', () => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = {
      chatId: 'REPLACE_WITH_CHAT_ID',
      text: '<p class="someVeryLongClassNameOfTheEditorMarkup">x</p>',
    };

    expect(findLeaks(sanitizeWorkflow(workflow, locals))).toEqual([]);
  });

  it('does not take ids of nodes and placeholders for tokens', () => {
    const workflow = raw();
    workflow.nodes[1]!.parameters = {
      chatId: 'REPLACE_WITH_CHAT_ID',
      text: 'REPLACE_WITH_SHARED_SPREADSHEET_URL',
    };

    expect(findLeaks(sanitizeWorkflow(workflow, locals))).toEqual([]);
  });
});

describe('restoreWorkflow (D-87)', () => {
  it('puts the real values back where the placeholders are', () => {
    const { workflow, missing } = restoreWorkflow(
      sanitizeWorkflow(raw(), locals),
      locals,
    );

    expect(missing).toEqual([]);
    expect(workflow.nodes[0]?.parameters).toMatchObject({
      documentId: { value: SHEET, mode: 'url' },
    });
    expect(workflow.nodes[1]?.parameters).toMatchObject({
      chatId: '-1001234567890',
    });
  });

  it('puts the bare id where a node takes the sheet by id', () => {
    const source = raw();
    source.nodes[0]!.parameters = {
      documentId: { __rl: true, value: SHEET_ID, mode: 'id' },
    };

    const { workflow } = restoreWorkflow(
      sanitizeWorkflow(source, locals),
      locals,
    );

    expect(workflow.nodes[0]?.parameters).toMatchObject({
      documentId: { value: SHEET_ID, mode: 'id' },
    });
  });

  it('names the placeholders that local.json does not know, and leaves them', () => {
    const clean = sanitizeWorkflow(raw(), locals);

    const { workflow, missing } = restoreWorkflow(clean, {
      REPLACE_WITH_CHAT_ID: '-1001234567890',
    });

    expect(missing).toEqual([
      'REPLACE_WITH_RESPONSIBLE',
      'REPLACE_WITH_SPREADSHEET_URL',
    ]);
    expect(JSON.stringify(workflow)).toContain('REPLACE_WITH_SPREADSHEET_URL');
  });

  it('round trips: an export of an import is the file that was imported', () => {
    const clean = sanitizeWorkflow(raw(), locals);

    const { workflow } = restoreWorkflow(clean, locals);

    expect(sanitizeWorkflow(workflow, locals)).toEqual(clean);
  });
});

describe('sameWorkflow and slug (D-87)', () => {
  const named = (...names: string[]): Workflow => ({
    name: 'x',
    nodes: names.map((name) => ({ name, type: 't', parameters: {} })),
    connections: {},
  });

  it('takes a workflow with nearly the same nodes for the same one', () => {
    expect(
      sameWorkflow(named('a', 'b', 'c', 'd'), named('a', 'b', 'c', 'd', 'e')),
    ).toBe(true);
    expect(sameWorkflow(named('a', 'b'), named('x', 'y'))).toBe(false);
  });

  it('makes a file name out of a Ukrainian title', () => {
    expect(slug('Запис на отримання ключів')).toBe(
      'zapys-na-otrymannia-kliuchiv',
    );
    expect(slug('Моніторинг черги → Telegram')).toBe(
      'monitorynh-cherhy-telegram',
    );
    expect(slug('???')).toBe('workflow');
  });
});
