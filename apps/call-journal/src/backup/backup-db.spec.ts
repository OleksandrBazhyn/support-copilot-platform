import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import { backupDatabase, pendingMigrations } from './backup-db.js';

describe('backupDatabase', () => {
  let db: TestDatabase;
  let dir: string;
  const at = (seconds: number) =>
    new Date(Date.UTC(2026, 0, 15, 10, 0, seconds));

  beforeEach(async () => {
    db = await createTestDatabase();
    dir = join(dirname(db.file), 'backups');
    // anonymized fixture only
    await db.prisma.call.create({
      data: { unitalkCallId: '1000000001', rawPayload: {} },
    });
  });

  afterEach(async () => {
    await db.cleanup();
  });

  const names = () => readdir(dir);

  it('saves a copy that opens and has the same rows', async () => {
    const file = await backupDatabase(db.file, 'shutdown', 14, at(0));

    expect(file).toBe(join(dir, 'shutdown-20260115-100000000.sqlite'));
    const copy = new Database(file as string, { readonly: true });
    const row = copy.prepare('SELECT unitalk_call_id FROM calls').get();
    copy.close();
    expect(row).toEqual({ unitalk_call_id: '1000000001' });
  });

  it('keeps only the newest copies of a kind', async () => {
    for (const second of [0, 1, 2, 3]) {
      await backupDatabase(db.file, 'shutdown', 2, at(second));
    }

    expect(await names()).toEqual([
      'shutdown-20260115-100002000.sqlite',
      'shutdown-20260115-100003000.sqlite',
    ]);
  });

  it('rotates each kind on its own', async () => {
    await backupDatabase(db.file, 'pre-migrate', 1, at(0));
    await backupDatabase(db.file, 'shutdown', 1, at(1));
    await backupDatabase(db.file, 'shutdown', 1, at(2));

    expect(await names()).toEqual([
      'pre-migrate-20260115-100000000.sqlite',
      'shutdown-20260115-100002000.sqlite',
    ]);
  });

  it('keeps the daily snapshots apart from the other kinds', async () => {
    await backupDatabase(db.file, 'shutdown', 1, at(0));
    for (const second of [1, 2, 3]) {
      await backupDatabase(db.file, 'daily', 2, at(second));
    }

    expect(await names()).toEqual([
      'daily-20260115-100002000.sqlite',
      'daily-20260115-100003000.sqlite',
      'shutdown-20260115-100000000.sqlite',
    ]);
  });

  it('leaves files that are not its own copies alone', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'notes.txt'), 'mine');

    await backupDatabase(db.file, 'shutdown', 1, at(0));
    await backupDatabase(db.file, 'shutdown', 1, at(1));

    expect(await names()).toContain('notes.txt');
  });

  it('does nothing when there is no database yet', async () => {
    await rm(db.file);

    await expect(
      backupDatabase(db.file, 'shutdown', 14, at(0)),
    ).resolves.toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it('skips an in-memory database', async () => {
    await expect(
      backupDatabase(':memory:', 'shutdown', 14, at(0)),
    ).resolves.toBeNull();
  });
});

describe('pendingMigrations', () => {
  let db: TestDatabase;
  let migrations: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    migrations = join(dirname(db.file), 'migrations');
    await mkdir(join(migrations, '20260101000000_init'), { recursive: true });
    await mkdir(join(migrations, '20260102000000_next'), { recursive: true });
    await writeFile(join(migrations, 'migration_lock.toml'), 'x');
  });

  afterEach(async () => {
    await db.cleanup();
  });

  const record = (applied: [string, string | null][]) => {
    const raw = new Database(db.file);
    raw.exec(
      'CREATE TABLE _prisma_migrations (migration_name TEXT, finished_at TEXT)',
    );
    const insert = raw.prepare('INSERT INTO _prisma_migrations VALUES (?, ?)');
    for (const [name, finished] of applied) insert.run(name, finished);
    raw.close();
  };

  it('lists the migrations the database has not applied', () => {
    record([['20260101000000_init', '2026-01-01']]);

    expect(pendingMigrations(db.file, migrations)).toEqual([
      '20260102000000_next',
    ]);
  });

  it('is empty when everything is applied', () => {
    record([
      ['20260101000000_init', '2026-01-01'],
      ['20260102000000_next', '2026-01-02'],
    ]);

    expect(pendingMigrations(db.file, migrations)).toEqual([]);
  });

  it('counts a migration that did not finish as pending', () => {
    record([
      ['20260101000000_init', '2026-01-01'],
      ['20260102000000_next', null],
    ]);

    expect(pendingMigrations(db.file, migrations)).toEqual([
      '20260102000000_next',
    ]);
  });

  it('treats a database that was never migrated as all pending', () => {
    expect(pendingMigrations(db.file, migrations)).toEqual([
      '20260101000000_init',
      '20260102000000_next',
    ]);
  });
});
