import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

// `shutdown`: the app is stopping; `pre-migrate`: migrations are about to run;
// `pre-reset`: reset-tickets-cli is about to delete the tickets; `daily`: the
// nightly snapshot for a stop that no hook sees (`kill -9`, OOM, power loss).
// Each kind is rotated on its own, so frequent restarts cannot push out the
// copy made before a migration.
export type BackupKind = 'shutdown' | 'pre-migrate' | 'pre-reset' | 'daily';

// UTC, with milliseconds: names sort by time and never collide
const stamp = (date: Date) =>
  date
    .toISOString()
    .replace(/\.(\d{3})Z$/, '$1')
    .replace(/[-:]/g, '')
    .replace('T', '-');

const nameOf = (kind: BackupKind) =>
  new RegExp(`^${kind}-\\d{8}-\\d{9}\\.sqlite$`);

/**
 * Copies the database into `backups/` next to it and keeps the newest `keep`
 * copies of this kind. Returns the new file, or null when there is no
 * database yet (first start, in-memory tests).
 */
export async function backupDatabase(
  dbPath: string,
  kind: BackupKind,
  keep: number,
  now = new Date(),
): Promise<string | null> {
  if (dbPath === ':memory:' || !existsSync(dbPath)) return null;

  const dir = join(dirname(dbPath), 'backups');
  await mkdir(dir, { recursive: true });
  const target = join(dir, `${kind}-${stamp(now)}.sqlite`);

  // better-sqlite3's own backup, not `cp`: the copy is consistent even if
  // something writes while it runs
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }

  const copies = (await readdir(dir)).filter((name) => nameOf(kind).test(name));
  for (const name of copies.sort().reverse().slice(keep)) {
    await rm(join(dir, name));
  }
  return target;
}

/**
 * Migrations in `migrationsDir` that the database has not applied yet. A file
 * that was never migrated (no `_prisma_migrations`) counts as all pending.
 */
export function pendingMigrations(
  dbPath: string,
  migrationsDir: string,
): string[] {
  const all = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const table = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'",
      )
      .get();
    if (!table) return all;

    const applied = new Set(
      (
        db
          .prepare(
            'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL',
          )
          .all() as { migration_name: string }[]
      ).map((row) => row.migration_name),
    );
    return all.filter((name) => !applied.has(name));
  } finally {
    db.close();
  }
}
