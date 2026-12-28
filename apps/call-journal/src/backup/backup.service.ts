import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { Env } from '../config/env.validation.js';
import { backupDatabase, type BackupKind } from './backup-db.js';

@Injectable()
export class BackupService implements OnApplicationShutdown {
  private readonly logger = new Logger(BackupService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  // Nest closes the Prisma connection first (onModuleDestroy), so this copies
  // a file nobody is writing to. A failed copy must not block the shutdown.
  // Only in production: `nest start --watch` stops the app on every saved
  // file, and those copies would push the useful ones out of the rotation.
  async onApplicationShutdown(): Promise<void> {
    await this.copy('shutdown', 'copy on shutdown');
  }

  // D-29: a copy at shutdown is not made after `kill -9`, OOM or a power cut,
  // so once a night (Kyiv time, outside working hours) the file is copied while
  // the app runs; `db.backup()` stays consistent with concurrent writes.
  @Cron('30 3 * * *', { timeZone: 'Europe/Kyiv' })
  async dailySnapshot(): Promise<void> {
    await this.copy('daily', 'daily snapshot');
  }

  private async copy(kind: BackupKind, what: string): Promise<void> {
    if (this.config.get('NODE_ENV', { infer: true }) !== 'production') return;
    try {
      const file = await backupDatabase(
        this.config.get('DB_PATH', { infer: true }),
        kind,
        this.config.get('BACKUP_KEEP', { infer: true }),
      );
      if (file) this.logger.log(`${what} saved (${file})`);
    } catch (error) {
      // the message may quote a path, the class name is enough to look into
      const reason =
        error instanceof Error ? error.constructor.name : 'unknown';
      this.logger.error(`${what} failed (${reason})`);
    }
  }
}
