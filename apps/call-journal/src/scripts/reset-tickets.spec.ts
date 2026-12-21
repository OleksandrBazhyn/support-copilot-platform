import { readFile } from 'node:fs/promises';
import Database from 'better-sqlite3';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { backupDatabase } from '../backup/backup-db.js';
import { openReadonlyPrisma } from './compare-models.js';
import { ResetRefusedError, resetTickets } from './reset-tickets.js';

// fixtures: not a real phone, text or link
const PHONE = '380000000001';
const AT = '2026-01-15T08:00:00.000+00:00';

describe('resetTickets', () => {
  let db: TestDatabase;
  let lines: string[];

  beforeEach(async () => {
    db = await createTestDatabase();
    lines = [];
  });
  afterEach(async () => {
    await db.cleanup();
  });

  const raw = <T>(fn: (d: Database.Database) => T): T => {
    const d = new Database(db.file);
    try {
      return fn(d);
    } finally {
      d.close();
    }
  };

  const seed = () =>
    raw((d) => {
      d.prepare(
        `INSERT INTO products (name) VALUES ('Тестовий продукт')`,
      ).run();
      const ticket = d
        .prepare(
          `INSERT INTO tickets (contact, summary, opened_at, last_call_at, is_technical)
           VALUES (?, 'Тестове звернення', ?, ?, 0)`,
        )
        .run(PHONE, AT, AT).lastInsertRowid;
      d.prepare(
        `INSERT INTO ticket_products (ticket_id, product_id) SELECT ?, id FROM products`,
      ).run(ticket);
      const call = (
        id: string,
        status: string,
        opts: { transcript?: boolean; ticket?: boolean; content?: number } = {},
      ) => {
        const callId = d
          .prepare(
            `INSERT INTO calls (unitalk_call_id, raw_payload, proc_status, attempts, error,
               ticket_id, has_content, call_summary, is_technical, processed_at)
             VALUES (?, '{}', ?, 2, 'old', ?, ?, 'Тестова нотатка', 1, ?)`,
          )
          .run(
            id,
            status,
            opts.ticket ? ticket : null,
            opts.content ?? 1,
            AT,
          ).lastInsertRowid;
        if (opts.transcript !== false) {
          d.prepare(
            `INSERT INTO call_transcripts (call_id, text) VALUES (?, 'Тестовий текст')`,
          ).run(callId);
        }
      };
      call('done', 'done', { ticket: true });
      call('silent', 'done', { content: 0 });
      call('done-no-transcript', 'done', { transcript: false });
      for (const status of ['pending', 'transcribed', 'skipped', 'failed']) {
        call(status, status);
      }
    });

  const state = () =>
    raw((d) => ({
      tickets: d.prepare('SELECT COUNT(*) AS n FROM tickets').get(),
      links: d.prepare('SELECT COUNT(*) AS n FROM ticket_products').get(),
      calls: d.prepare('SELECT * FROM calls ORDER BY id').all(),
    }));
  const status = (id: string) =>
    raw(
      (d) =>
        (
          d
            .prepare('SELECT proc_status FROM calls WHERE unitalk_call_id = ?')
            .get(id) as { proc_status: string }
        ).proc_status,
    );

  const run = async (
    apply: boolean,
    backup?: typeof backupDatabase,
  ): Promise<void> => {
    const prisma = openReadonlyPrisma(db.file);
    try {
      await resetTickets({
        prisma,
        dbPath: db.file,
        apply,
        keep: 3,
        write: (line) => lines.push(line),
        backup,
      });
    } finally {
      await prisma.$disconnect();
    }
  };

  it('dry run prints the numbers and changes nothing', async () => {
    seed();
    const before = state();

    await run(false);

    expect(state()).toEqual(before);
    const out = lines.join('\n');
    expect(out).toContain('tickets: 1');
    expect(out).toContain('ticket_products: 1');
    expect(out).toContain('calls to return to transcribed: 2');
    expect(out).toContain('done calls skipped (no transcript): 1');
    expect(out).toContain('dry run');
    expect(out).not.toContain(PHONE);
    expect(out).not.toContain('Тестов');
  });

  it('dry run connection cannot write', async () => {
    seed();
    const readonly = openReadonlyPrisma(db.file);
    try {
      await expect(readonly.ticket.deleteMany({})).rejects.toThrow();
      await expect(
        readonly.call.updateMany({ data: { attempts: 9 } }),
      ).rejects.toThrow();
    } finally {
      await readonly.$disconnect();
    }
  });

  it('apply deletes the tickets and returns only done calls with a transcript', async () => {
    seed();
    const products = () =>
      raw((d) => d.prepare('SELECT COUNT(*) AS n FROM products').get());
    const productsBefore = products();

    await run(true);

    expect(state().tickets).toEqual({ n: 0 });
    expect(state().links).toEqual({ n: 0 });
    expect(status('done')).toBe('transcribed');
    expect(status('silent')).toBe('transcribed');
    expect(status('done-no-transcript')).toBe('done');
    for (const untouched of ['pending', 'transcribed', 'skipped', 'failed']) {
      expect(status(untouched)).toBe(untouched);
    }
    const returned = raw((d) =>
      d.prepare(`SELECT * FROM calls WHERE unitalk_call_id = 'silent'`).get(),
    );
    expect(returned).toMatchObject({
      call_summary: null,
      is_technical: null,
      has_content: null,
      processed_at: null,
      attempts: 0,
      error: null,
      next_attempt_at: null,
      processing_started_at: null,
      ticket_id: null,
    });
    // calls that stay as they are keep their data
    expect(
      raw((d) =>
        d
          .prepare(
            `SELECT attempts, error, call_summary FROM calls WHERE unitalk_call_id = 'failed'`,
          )
          .get(),
      ),
    ).toEqual({ attempts: 2, error: 'old', call_summary: 'Тестова нотатка' });
    // the transcripts stay; products and request types are not touched
    expect(
      raw((d) => d.prepare('SELECT COUNT(*) AS n FROM call_transcripts').get()),
    ).toEqual({ n: 6 });
    expect(products()).toEqual(productsBefore);
    expect(lines).toContain('deleted tickets: 1');
    expect(lines).toContain('calls returned to transcribed: 2');
  });

  it('makes the copy before the changes and prints its path', async () => {
    seed();

    await run(true);

    const line = lines.find((l) => l.startsWith('backup saved: '));
    expect(line).toBeDefined();
    const path = line!.slice('backup saved: '.length);
    expect(path).toContain('pre-reset-');
    // the copy holds the state before: the ticket and the done call
    const copy = new Database(path, { readonly: true });
    try {
      expect(copy.prepare('SELECT COUNT(*) AS n FROM tickets').get()).toEqual({
        n: 1,
      });
      expect(
        copy
          .prepare(`SELECT proc_status FROM calls WHERE unitalk_call_id='done'`)
          .get(),
      ).toEqual({ proc_status: 'done' });
    } finally {
      copy.close();
    }
    expect((await readFile(path)).length).toBeGreaterThan(0);
  });

  it('changes nothing when the copy fails', async () => {
    seed();
    const before = state();

    await expect(
      run(true, () => Promise.reject(new Error('disk full'))),
    ).rejects.toThrow('disk full');

    expect(state()).toEqual(before);
  });

  it('refuses while a call is summarizing or transcribing', async () => {
    seed();
    for (const busy of ['summarizing', 'transcribing']) {
      raw((d) =>
        d
          .prepare(
            `INSERT INTO calls (unitalk_call_id, raw_payload, proc_status) VALUES (?, '{}', ?)`,
          )
          .run(`busy-${busy}`, busy),
      );
      const before = state();
      let copied = false;
      await expect(
        run(true, () => {
          copied = true;
          return Promise.resolve('x');
        }),
      ).rejects.toThrow(ResetRefusedError);
      expect(copied).toBe(false);
      expect(state()).toEqual(before);
      raw((d) =>
        d
          .prepare('DELETE FROM calls WHERE unitalk_call_id = ?')
          .run(`busy-${busy}`),
      );
    }
  });

  it('the returned calls are ready for the queue', async () => {
    seed();
    await run(true);

    const rows = raw((d) =>
      d
        .prepare(
          `SELECT unitalk_call_id AS id FROM calls
           WHERE proc_status = 'transcribed' AND attempts = 0 AND next_attempt_at IS NULL
           ORDER BY id`,
        )
        .all(),
    );
    // the call that was already `transcribed` keeps its own attempts
    expect(rows).toEqual([{ id: 'done' }, { id: 'silent' }]);
  });
});
