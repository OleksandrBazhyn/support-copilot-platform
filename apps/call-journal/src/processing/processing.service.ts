import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import type { Call } from '../generated/prisma/client.js';
import {
  ProcessingError,
  TranscriberUnavailableError,
} from './processing.errors.js';
import { recordingUrl } from './recording-url.js';
import {
  TRANSCRIPTION_PROVIDER,
  type TranscriptionProvider,
} from './transcription.provider.js';

// our own messages are safe; for anything else only the class name, since
// query parameters may hold the transcript or the phone
const reasonOf = (error: unknown): string => {
  if (error instanceof ProcessingError) return error.message;
  return error instanceof Error ? error.constructor.name : 'unknown';
};

@Injectable()
export class ProcessingService implements OnModuleInit {
  private readonly logger = new Logger(ProcessingService.name);
  private running = false;

  constructor(
    private readonly callsService: CallsService,
    private readonly config: ConfigService<Env, true>,
    @Inject(TRANSCRIPTION_PROVIDER)
    private readonly transcriber: TranscriptionProvider,
  ) {}

  onModuleInit(): void {
    if (!this.enabled()) {
      this.logger.warn('processing is off (PROCESSING_ENABLED=false)');
    }
  }

  private enabled(): boolean {
    return this.config.get('PROCESSING_ENABLED', { infer: true });
  }

  // @Interval does not wait for the previous run, hence the flag: calls are
  // processed one at a time
  @Interval(10_000)
  async tick(): Promise<void> {
    // calls stay queued: nothing is claimed, downloaded or transcribed
    if (!this.enabled() || this.running) return;
    this.running = true;
    try {
      const released = await this.callsService.releaseStale();
      if (released) this.logger.warn(`released stale calls: ${released}`);

      const call = await this.callsService.claimNext(
        this.config.get('OPERATOR_EXTENSIONS', { infer: true }),
      );
      if (call) await this.process(call);
    } catch (error) {
      this.logger.error(`worker failed (${reasonOf(error)})`);
    } finally {
      this.running = false;
    }
  }

  private async process(call: Call): Promise<void> {
    const id = `call ${call.unitalkCallId}`;
    try {
      if (call.durationSec === 0) {
        await this.callsService.skip(call, 'no conversation');
        this.logger.log(`${id}: skipped (no conversation)`);
        return;
      }
      this.logger.log(`${id}: transcribing`);
      const { link } =
        (call.rawPayload as { call?: { link?: unknown } }).call ?? {};
      // checked here, before any provider: a provider may pass the link on to
      // another service that would download it
      const text = await this.transcriber.transcribe(recordingUrl(link));
      // step 4 (LLM) will continue from here
      await this.callsService.complete(call, text);
      this.logger.log(`${id}: transcribed`);
    } catch (error) {
      const reason = reasonOf(error);
      this.logger.warn(`${id}: ${reason}`);
      if (error instanceof TranscriberUnavailableError) {
        await this.callsService.postpone(call, reason);
      } else {
        await this.callsService.retryLater(call, reason);
      }
    }
  }
}
