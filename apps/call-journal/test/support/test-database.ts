import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import Database from 'better-sqlite3';
import { PrismaClient } from '../../src/generated/prisma/client.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../prisma/migrations');

export interface TestDatabase {
  prisma: PrismaClient;
  /** Path to the SQLite file, for code that opens the database itself. */
  file: string;
  /** Disconnects the client and removes the temporary directory. */
  cleanup: () => Promise<void>;
}

// Applies the real migration files, so tests run against the same schema
// as production. Directory names start with a timestamp, so sorting by name
// gives the order in which they were created.
async function applyMigrations(file: string): Promise<void> {
  const entries = await readdir(MIGRATIONS_DIR, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const db = new Database(file);
  try {
    for (const name of names) {
      db.exec(
        await readFile(join(MIGRATIONS_DIR, name, 'migration.sql'), 'utf8'),
      );
    }
  } finally {
    db.close();
  }
}

/** A throwaway SQLite database with the current schema, one per test. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const dir = await mkdtemp(join(tmpdir(), 'call-journal-'));
  try {
    const file = join(dir, 'test.sqlite');
    await applyMigrations(file);
    const prisma = new PrismaClient({
      adapter: new PrismaBetterSqlite3({ url: `file:${file}` }),
    });
    return {
      prisma,
      file,
      cleanup: async () => {
        try {
          await prisma.$disconnect();
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
