import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const MIGRATIONS_DIR = join(import.meta.dirname, '../prisma/migrations');
const MIGRATION = '20261221140000_add_ticket_company';

// D-62 on the real SQL file: old tickets keep their rows, the new columns are
// empty
describe('migration: company of a ticket (D-62)', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'call-journal-company-'));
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
      `INSERT INTO tickets (contact, summary, opened_at, last_call_at, is_technical)
       VALUES ('380000000001', 'Тестове звернення', 0, 0, 0)`,
    ).run();
    db.exec(
      await readFile(join(MIGRATIONS_DIR, MIGRATION, 'migration.sql'), 'utf8'),
    );
  });

  afterEach(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('adds nullable edrpou and company_title and leaves old rows as they were', () => {
    const row = db.prepare('SELECT * FROM tickets').get() as Record<
      string,
      unknown
    >;
    expect(row).toMatchObject({
      contact: '380000000001',
      summary: 'Тестове звернення',
      edrpou: null,
      company_title: null,
    });
  });

  it('stores a company on a ticket', () => {
    db.prepare(
      `UPDATE tickets SET edrpou = '12345678', company_title = 'Тест ТОВ'`,
    ).run();
    expect(
      db.prepare('SELECT edrpou, company_title FROM tickets').get(),
    ).toEqual({ edrpou: '12345678', company_title: 'Тест ТОВ' });
  });
});
