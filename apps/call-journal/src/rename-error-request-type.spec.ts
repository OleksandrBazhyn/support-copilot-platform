import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const MIGRATIONS_DIR = join(import.meta.dirname, '../prisma/migrations');
const MIGRATION = '20261221130000_rename_error_request_type';

// D-57 on the real SQL file: the database is brought to the state before the
// migration, a ticket is linked to the old type, then the migration runs
describe('migration: rename the request type "Помилка" (D-57)', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'call-journal-rename-type-'));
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
  });

  afterEach(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const migrate = async () =>
    db.exec(
      await readFile(join(MIGRATIONS_DIR, MIGRATION, 'migration.sql'), 'utf8'),
    );

  const types = () =>
    db.prepare('SELECT id, name FROM request_types ORDER BY id').all() as {
      id: number;
      name: string;
    }[];

  it('renames the type and keeps its id and the ticket linked to it', async () => {
    const before = types();
    const old = before.find((t) => t.name === 'Помилка');
    expect(old).toBeDefined();
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO tickets (contact, summary, opened_at, last_call_at, is_technical, request_type_id)
         VALUES ('380000000001', 'Тестове звернення', '2026-01-15T08:00:00.000+00:00',
                 '2026-01-15T08:00:00.000+00:00', 0, ?)`,
      )
      .run(old!.id);

    await migrate();

    const after = types();
    expect(after).toHaveLength(7);
    expect(after.find((t) => t.id === old!.id)?.name).toBe('Помилка ПЗ');
    expect(after.some((t) => t.name === 'Помилка')).toBe(false);
    expect(
      db
        .prepare('SELECT request_type_id FROM tickets WHERE id = ?')
        .get(lastInsertRowid),
    ).toEqual({ request_type_id: old!.id });
  });

  it('leaves the other types as they are', async () => {
    const others = types().filter((t) => t.name !== 'Помилка');

    await migrate();

    expect(types().filter((t) => t.name !== 'Помилка ПЗ')).toEqual(others);
  });
});
