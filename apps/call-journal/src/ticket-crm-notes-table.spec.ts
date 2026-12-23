import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const MIGRATIONS_DIR = join(import.meta.dirname, '../prisma/migrations');
const MIGRATION = '20261223150000_add_ticket_crm_notes';

// D-77 on the real SQL file: the migration only adds a table. Tickets, and
// the `crm_note_id` and `crm_synced_at` they already hold, stay as they were.
describe('migration: CRM notes of a ticket (D-77)', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'call-journal-crm-notes-'));
    db = new Database(join(dir, 'test.sqlite'));
    const names = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const index = names.indexOf(MIGRATION);
    expect(index).toBeGreaterThan(0);
    for (const name of names.slice(0, index)) {
      db.exec(
        await readFile(join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'),
      );
    }
    db.prepare(
      `INSERT INTO tickets (contact, summary, opened_at, last_call_at, is_technical, crm_note_id, crm_synced_at)
       VALUES ('380000000001', 'Тестове звернення', 0, 0, 0, 7, 1000)`,
    ).run();
    db.exec(
      await readFile(join(MIGRATIONS_DIR, MIGRATION, 'migration.sql'), 'utf8'),
    );
  });

  afterEach(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps the ticket and the note columns it already had', () => {
    expect(
      db
        .prepare('SELECT summary, crm_note_id, crm_synced_at FROM tickets')
        .get(),
    ).toEqual({
      summary: 'Тестове звернення',
      crm_note_id: 7,
      crm_synced_at: 1000,
    });
  });

  it('stores one note per card of a ticket', () => {
    const insert = db.prepare(
      `INSERT INTO ticket_crm_notes (ticket_id, entity, entity_id, note_id)
       VALUES (1, ?, ?, ?)`,
    );
    insert.run('contacts', 5, 90);
    insert.run('companies', 5, 91);
    expect(() => insert.run('contacts', 5, 92)).toThrow(/UNIQUE/);
    expect(
      db.prepare('SELECT count(*) AS n FROM ticket_crm_notes').get(),
    ).toEqual({ n: 2 });
  });

  it('removes the notes with the ticket', () => {
    db.pragma('foreign_keys = ON');
    db.prepare(
      `INSERT INTO ticket_crm_notes (ticket_id, entity, entity_id, note_id)
       VALUES (1, 'contacts', 5, 90)`,
    ).run();
    db.prepare('DELETE FROM tickets').run();
    expect(
      db.prepare('SELECT count(*) AS n FROM ticket_crm_notes').get(),
    ).toEqual({ n: 0 });
  });
});
