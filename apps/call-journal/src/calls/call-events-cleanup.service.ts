import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { Env } from '../config/env.validation.js';
import { CallsService } from './calls.service.js';

// D-86: the events of the calls are a trail, not an archive: those older than
// EVENTS_KEEP_DAYS go once a night, after the daily database snapshot
@Injectable()
export class CallEventsCleanupService {
  private readonly logger = new Logger(CallEventsCleanupService.name);

  constructor(
    private readonly calls: CallsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // like the snapshot: only in production, so that `start:dev` and tests do
  // not delete anything
  @Cron('45 3 * * *', { timeZone: 'Europe/Kyiv' })
  async purge(): Promise<void> {
    if (this.config.get('NODE_ENV', { infer: true }) !== 'production') return;
    try {
      const deleted = await this.calls.purgeEvents(
        this.config.get('EVENTS_KEEP_DAYS', { infer: true }),
      );
      this.logger.log(`old call events deleted: ${deleted}`);
    } catch (error) {
      // the class of the error is enough; the text may quote a query
      const reason =
        error instanceof Error ? error.constructor.name : 'unknown';
      this.logger.error(`call events purge failed (${reason})`);
    }
  }
}
