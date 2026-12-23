import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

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
      expect(workflow.meta).not.toHaveProperty('instanceId');
      for (const node of workflow.nodes) {
        for (const credential of Object.values(node.credentials ?? {})) {
          expect(credential).not.toHaveProperty('id');
        }
      }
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
      batching: { batch: { batchSize: 1, batchInterval: 1000 } },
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
