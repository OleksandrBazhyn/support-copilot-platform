import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';

@Injectable()
export class ProcessingService {
  private readonly logger = new Logger(ProcessingService.name);
  private running = false;

  constructor(
    private readonly callsService: CallsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // @Interval does not wait for the previous run, hence the flag: calls are
  // processed one at a time
  @Interval(10_000)
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const released = await this.callsService.releaseStale();
      if (released) this.logger.warn(`released stale calls: ${released}`);

      const call = await this.callsService.claimNext(
        this.config.get('OPERATOR_EXTENSIONS', { infer: true }),
      );
      if (!call) return;
      this.logger.log(`call ${call.unitalkCallId}: processing`);
      // TODO step 3b/3c: download the recording and transcribe it
    } catch (error) {
      // the class name only: query parameters may hold personal data
      const name = error instanceof Error ? error.constructor.name : 'unknown';
      this.logger.error(`worker failed (${name})`);
    } finally {
      this.running = false;
    }
  }
}
