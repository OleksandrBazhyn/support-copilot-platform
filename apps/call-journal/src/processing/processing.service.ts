import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { CallsService } from '../calls/calls.service.js';
import type { Env } from '../config/env.validation.js';
import type { Call } from '../generated/prisma/client.js';
import { TicketsService } from '../tickets/tickets.service.js';
import {
  LLM_PROVIDER,
  type CallAnalysis,
  type CompanyOption,
  type LlmProvider,
} from './llm.provider.js';
import {
  COMPANIES_PROVIDER,
  type CompaniesProvider,
} from './companies.provider.js';
import {
  CompaniesUnavailableError,
  LlmAuthError,
  LlmUnavailableError,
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

// a call without content: nothing of the ticket fields is used (D-23, D-54)
const NO_CONTENT: CallAnalysis = {
  has_content: false,
  call_summary: '',
  is_technical: false,
  ticket_id: null,
  ticket_summary: '',
  ticket_status: 'IN_PROGRESS',
  products: [],
  request_type: null,
  company_index: null,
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
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    private readonly tickets: TicketsService,
    @Inject(COMPANIES_PROVIDER) private readonly companies: CompaniesProvider,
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

      // one call per run: a transcribed one first, so that it reaches `done`
      // sooner and calls of one client wait for each other less (D-22)
      const operators = this.config.get('OPERATOR_EXTENSIONS', { infer: true });
      const transcribed = await this.callsService.claimTranscribed(operators);
      if (transcribed) {
        await this.summarize(transcribed.call, transcribed.text);
        return;
      }
      const call = await this.callsService.claimNext(operators);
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
      const minSec = this.config.get('MIN_TRANSCRIBE_SEC', { infer: true });
      // 0 s is never transcribed, whatever the threshold; an unknown duration
      // (null) is not skipped; too short: the gateway would answer 503 for
      // ever (D-52)
      const { durationSec } = call;
      if (durationSec === 0 || (durationSec !== null && durationSec < minSec)) {
        await this.callsService.skip(call, 'no conversation');
        this.logger.log(
          `${id}: skipped (no conversation, ${durationSec} s, threshold ${minSec} s)`,
        );
        return;
      }
      this.logger.log(`${id}: transcribing`);
      const { link } =
        (call.rawPayload as { call?: { link?: unknown } }).call ?? {};
      // checked here, before any provider: a provider may pass the link on to
      // another service that would download it
      const text = await this.transcriber.transcribe(recordingUrl(link));
      // the LLM step is the next run: a failure there must not repeat this one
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

  private async summarize(call: Call, text: string | null): Promise<void> {
    const id = `call ${call.unitalkCallId}`;
    try {
      if (text === null) throw new ProcessingError('transcript is missing');
      this.logger.log(`${id}: summarizing`);
      // no words, no content: the LLM is not asked (D-23)
      const { analysis, companies } =
        text.trim() === ''
          ? { analysis: NO_CONTENT, companies: [] }
          : await this.analyze(call, text);
      const written = await this.callsService.finish(
        call,
        analysis,
        new Date(),
        companies,
      );
      this.logger.log(`${id}: ${written ? 'done' : 'result is late, dropped'}`);
    } catch (error) {
      const reason = reasonOf(error);
      // a rejected key does not pass by itself: `error` so that it can be told
      // from the rest (the queue still waits, D-11)
      if (error instanceof LlmAuthError) this.logger.error(`${id}: ${reason}`);
      else this.logger.warn(`${id}: ${reason}`);
      if (
        error instanceof LlmUnavailableError ||
        error instanceof CompaniesUnavailableError
      ) {
        await this.callsService.postpone(call, reason);
      } else {
        await this.callsService.retryLater(call, reason);
      }
    }
  }

  // candidates and the reference come from the database (D-20, D-27); the
  // LLM decides, the write is `finish`
  // the companies come from the gateway (D-61, D-62); the list goes on to the
  // write, which takes the chosen company from it
  private async analyze(
    call: Call,
    transcript: string,
  ): Promise<{ analysis: CallAnalysis; companies: CompanyOption[] }> {
    // without them there are no candidates and no ticket to write
    if (call.phone === null || call.startedAt === null) {
      throw new ProcessingError('call has no phone or start time');
    }
    const [candidates, { products, requestTypes }, companies] =
      await Promise.all([
        this.tickets.findCandidates(call.phone, call.startedAt),
        this.tickets.dictionaries(),
        this.companies.companiesByPhone(call.phone),
      ]);
    const analysis = await this.llm.analyzeCall({
      transcript,
      candidates,
      products,
      requestTypes,
      companies,
    });
    return { analysis, companies };
  }
}
