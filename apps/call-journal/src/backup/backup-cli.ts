import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { envSchema } from '../config/env.validation.js';
import { backupDatabase, pendingMigrations } from './backup-db.js';

// Runs before `prisma migrate deploy` (see the Dockerfile). A failure stops
// the start: no migration without a copy to go back to.
const { DB_PATH, BACKUP_KEEP } = envSchema
  .pick({ DB_PATH: true, BACKUP_KEEP: true })
  .parse(process.env);

if (!existsSync(DB_PATH)) {
  console.log('backup: no database yet, nothing to copy');
} else if (!pendingMigrations(DB_PATH, resolve('prisma/migrations')).length) {
  console.log('backup: no pending migrations, no copy needed');
} else {
  const file = await backupDatabase(DB_PATH, 'pre-migrate', BACKUP_KEEP);
  console.log(`backup: copy before migration saved (${file})`);
}
