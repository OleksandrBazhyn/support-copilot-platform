import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const MIGRATIONS_DIR = join(import.meta.dirname, '../prisma/migrations');
const MIGRATION = '20261221120000_requeue_done_calls_without_ticket';

// D-24 on the real SQL file: the database is brought to the state before the
// migration, filled with fixtures, then the migration runs
describe('migration: requeue done calls without a ticket (D-24)', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'call-journal-requeue-'));
    db = new Database(join(dir, 'test.sqlite'));
    const names = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    // only the migrations before this one: nothing of a later one is needed
    const index = names.indexOf(MIGRATION);
    expect(index).toBeGreaterThan(0);
    for (const name of names.slice(0, index)) {
      db.exec(
        await readFile(join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'),
      );
    }
  });

  afterEach(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const ticket = () =>
    db
      .prepare(
        `INSERT INTO tickets (contact, summary, opened_at, last_call_at, is_technical)
         VALUES ('380000000001', 'Тестове звернення', '2026-01-15T08:00:00.000+00:00',
                 '2026-01-15T08:00:00.000+00:00', 0)`,
      )
      .run().lastInsertRowid;

  const insert = (
    unitalkCallId: string,
    procStatus: string,
    extra: {
      ticketId?: number | bigint | null;
      hasContent?: number | null;
    } = {},
  ) =>
    db
      .prepare(
        `INSERT INTO calls (unitalk_call_id, raw_payload, proc_status, attempts, error,
           ticket_id, has_content, call_summary, is_technical, processed_at)
         VALUES (?, '{}', ?, 2, 'old', ?, ?, 'Тестова нотатка', 1, '2026-01-15T09:00:00.000+00:00')`,
      )
      .run(
        unitalkCallId,
        procStatus,
        extra.ticketId ?? null,
        extra.hasContent === undefined ? 1 : extra.hasContent,
      );

  const row = (unitalkCallId: string) =>
    db
      .prepare('SELECT * FROM calls WHERE unitalk_call_id = ?')
      .get(unitalkCallId) as Record<string, unknown>;

  const migrate = async () =>
    db.exec(
      await readFile(join(MIGRATIONS_DIR, MIGRATION, 'migration.sql'), 'utf8'),
    );

  it('returns to transcribed only the done calls without a ticket that have content', async () => {
    const ticketId = ticket();
    insert('content', 'done');
    insert('undefined', 'done', { hasContent: null });
    insert('silent', 'done', { hasContent: 0 });
    insert('attached', 'done', { ticketId });
    insert('pending', 'pending');
    insert('failed', 'failed');
    insert('skipped', 'skipped');
    insert('transcribed', 'transcribed');

    await migrate();

    const status = (id: string) => row(id).proc_status;
    expect(status('content')).toBe('transcribed');
    expect(status('undefined')).toBe('transcribed');
    expect(status('silent')).toBe('done');
    expect(status('attached')).toBe('done');
    expect(status('pending')).toBe('pending');
    expect(status('failed')).toBe('failed');
    expect(status('skipped')).toBe('skipped');
    expect(status('transcribed')).toBe('transcribed');
  });

  it('clears the result and the attempts of a requeued call', async () => {
    insert('content', 'done');

    await migrate();

    expect(row('content')).toMatchObject({
      proc_status: 'transcribed',
      call_summary: null,
      is_technical: null,
      has_content: null,
      processed_at: null,
      attempts: 0,
      error: null,
      next_attempt_at: null,
      processing_started_at: null,
    });
  });

  it('keeps everything of a call that stays as it is', async () => {
    insert('silent', 'done', { hasContent: 0 });
    const before = row('silent');

    await migrate();

    expect(row('silent')).toEqual(before);
  });

  it('keeps the transcripts', async () => {
    const { lastInsertRowid } = insert('content', 'done');
    db.prepare(
      `INSERT INTO call_transcripts (call_id, text) VALUES (?, 'Тестовий текст')`,
    ).run(lastInsertRowid);

    await migrate();

    expect(db.prepare('SELECT text FROM call_transcripts').all()).toEqual([
      { text: 'Тестовий текст' },
    ]);
  });
});
