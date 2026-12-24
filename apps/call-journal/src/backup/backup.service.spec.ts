import { existsSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import {
  createTestDatabase,
  type TestDatabase,
} from '../../test/support/test-database.js';
import type { Env } from '../config/env.validation.js';
import { BackupService } from './backup.service.js';

describe('BackupService', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.cleanup();
  });

  const create = (dbPath: string, nodeEnv = 'production') =>
    new BackupService({
      get: (key: string) =>
        ({ DB_PATH: dbPath, NODE_ENV: nodeEnv, BACKUP_KEEP: 14 })[key],
    } as unknown as ConfigService<Env, true>);

  it('saves a copy when the application shuts down', async () => {
    await create(db.file).onApplicationShutdown();

    const copies = await readdir(join(dirname(db.file), 'backups'));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^shutdown-\d{8}-\d{9}\.sqlite$/);
  });

  it('does not copy in development, where every saved file restarts the app', async () => {
    await create(db.file, 'development').onApplicationShutdown();

    expect(existsSync(join(dirname(db.file), 'backups'))).toBe(false);
  });

  it('saves a daily snapshot in production', async () => {
    await create(db.file).dailySnapshot();

    const copies = await readdir(join(dirname(db.file), 'backups'));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^daily-\d{8}-\d{9}\.sqlite$/);
  });

  it('keeps BACKUP_KEEP daily snapshots', async () => {
    const service = new BackupService({
      get: (key: string) =>
        ({ DB_PATH: db.file, NODE_ENV: 'production', BACKUP_KEEP: 2 })[key],
    } as unknown as ConfigService<Env, true>);
    const dir = join(dirname(db.file), 'backups');

    for (let i = 0; i < 3; i++) {
      await service.dailySnapshot();
      // names carry milliseconds: copies must not collide
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    expect(await readdir(dir)).toHaveLength(2);
  });

  it('takes no daily snapshot in development or tests', async () => {
    await create(db.file, 'development').dailySnapshot();
    await create(db.file, 'test').dailySnapshot();

    expect(existsSync(join(dirname(db.file), 'backups'))).toBe(false);
  });

  it('never fails the schedule when a snapshot fails', async () => {
    const service = create(join(dirname(db.file), 'broken.sqlite'));
    await writeFile(join(dirname(db.file), 'broken.sqlite'), 'not a database');

    await expect(service.dailySnapshot()).resolves.toBeUndefined();
  });

  it('never blocks the shutdown when the copy fails', async () => {
    const service = create(join(dirname(db.file), 'broken.sqlite'));
    // an existing path that is not a database
    await writeFile(join(dirname(db.file), 'broken.sqlite'), 'not a database');

    await expect(service.onApplicationShutdown()).resolves.toBeUndefined();
  });
});
