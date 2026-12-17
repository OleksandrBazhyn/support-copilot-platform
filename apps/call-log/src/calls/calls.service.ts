import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { CallTranscript } from './call-transcript.entity.js';
import { Call, ProcStatus } from './call.entity.js';

const STALE_AFTER_MS = 10 * 60 * 1000;
const RETRY_STEP_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const UNAVAILABLE_PAUSE_MS = 60 * 1000;

export type NewCall = Pick<
  Call,
  | 'unitalkCallId'
  | 'startedAt'
  | 'phone'
  | 'direction'
  | 'operator'
  | 'durationSec'
  | 'rawPayload'
  | 'procStatus'
  | 'error'
>;

// the driver code or the class name; neither holds personal data
const errorCode = (error: unknown): string => {
  if (error instanceof QueryFailedError) {
    return String((error.driverError as { code?: unknown }).code);
  }
  return error instanceof Error ? error.constructor.name : 'unknown';
};

@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);

  constructor(
    @InjectRepository(Call) private readonly calls: Repository<Call>,
  ) {}

  // The unique index, not a prior SELECT, rejects duplicates (FR-2):
  // two simultaneous webhooks cannot both pass it.
  async createIfNew(call: NewCall): Promise<boolean> {
    try {
      await this.calls.save(this.calls.create(call));
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'SQLITE_CONSTRAINT_UNIQUE') return false;

      // never rethrow as is: the query parameters hold the phone and the
      // recording link, and Nest would print them
      this.logger.error(`call ${call.unitalkCallId}: not saved (${code})`);
      throw new InternalServerErrorException();
    }
  }

  // takes the oldest due call; null when the queue is empty (FR-5)
  async claimNext(operators: string[], now = new Date()): Promise<Call | null> {
    // rows stored before the operator filter existed must never be processed
    const pending = {
      procStatus: ProcStatus.PENDING,
      operator: In(operators),
    };
    const call = await this.calls.findOne({
      where: [
        { ...pending, nextAttemptAt: IsNull() },
        { ...pending, nextAttemptAt: LessThanOrEqual(now) },
      ],
      order: { startedAt: 'ASC', id: 'ASC' },
    });
    if (!call) return null;

    const claim = {
      procStatus: ProcStatus.PROCESSING,
      processingStartedAt: now,
    };
    // conditional on `pending`: whoever claimed it between the two queries wins
    const { affected } = await this.calls.update(
      { id: call.id, ...pending },
      claim,
    );
    return affected === 1 ? Object.assign(call, claim) : null;
  }

  // Calls left in `processing` by a crash or a restart (FR-9). It counts as an
  // attempt, so a recording that crashes the worker is not retried forever.
  async releaseStale(now = new Date()): Promise<number> {
    const stale = await this.calls.findBy({
      procStatus: ProcStatus.PROCESSING,
      processingStartedAt: LessThan(new Date(now.getTime() - STALE_AFTER_MS)),
    });
    for (const call of stale) await this.retryLater(call, 'interrupted', now);
    return stale.length;
  }

  // FR-8: a growing pause between attempts, `failed` after the third one
  async retryLater(
    call: Call,
    reason: string,
    now = new Date(),
  ): Promise<void> {
    const attempts = call.attempts + 1;
    const exhausted = attempts >= MAX_ATTEMPTS;
    await this.calls.update(call.id, {
      attempts,
      error: reason,
      procStatus: exhausted ? ProcStatus.FAILED : ProcStatus.PENDING,
      processingStartedAt: null,
      nextAttemptAt: exhausted
        ? null
        : new Date(now.getTime() + attempts * RETRY_STEP_MS),
    });
  }

  // the transcript and the status change together or not at all
  async complete(call: Call, text: string, now = new Date()): Promise<void> {
    await this.calls.manager.transaction(async (manager) => {
      await manager.upsert(CallTranscript, { callId: call.id, text }, [
        'callId',
      ]);
      await manager.update(Call, call.id, {
        procStatus: ProcStatus.DONE,
        processedAt: now,
        processingStartedAt: null,
        nextAttemptAt: null,
        error: null,
      });
    });
  }

  async skip(call: Call, reason: string, now = new Date()): Promise<void> {
    await this.calls.update(call.id, {
      procStatus: ProcStatus.SKIPPED,
      error: reason,
      processedAt: now,
      processingStartedAt: null,
    });
  }

  // back to the queue without using up an attempt
  async postpone(call: Call, reason: string, now = new Date()): Promise<void> {
    await this.calls.update(call.id, {
      procStatus: ProcStatus.PENDING,
      error: reason,
      processingStartedAt: null,
      nextAttemptAt: new Date(now.getTime() + UNAVAILABLE_PAUSE_MS),
    });
  }
}
