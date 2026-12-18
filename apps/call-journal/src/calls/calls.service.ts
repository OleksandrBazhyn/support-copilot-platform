import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { type Call, Prisma, ProcStatus } from '../generated/prisma/client.js';
import type { CallNote } from '../processing/llm.provider.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type NewCall = Pick<
  Prisma.CallCreateInput,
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

const STALE_AFTER_MS = 10 * 60 * 1000;
const RETRY_STEP_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const UNAVAILABLE_PAUSE_MS = 60 * 1000;

// where a call goes back to when its step fails, is interrupted or postponed
const STEP_START: Partial<Record<ProcStatus, ProcStatus>> = {
  [ProcStatus.TRANSCRIBING]: ProcStatus.PENDING,
  [ProcStatus.SUMMARIZING]: ProcStatus.TRANSCRIBED,
};

// the Prisma error code or the class name; neither holds personal data
const errorCode = (error: unknown): string => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  return error instanceof Error ? error.constructor.name : 'unknown';
};

@Injectable()
export class CallsService {
  private readonly logger = new Logger(CallsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // The unique index, not a prior SELECT, rejects duplicates (FR-2):
  // two simultaneous webhooks cannot both pass it.
  async createIfNew(call: NewCall): Promise<boolean> {
    try {
      await this.prisma.call.create({ data: call });
      return true;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'P2002') return false;

      // never rethrow as is: the query parameters hold the phone and the
      // recording link, and Nest would print them
      this.logger.error(`call ${call.unitalkCallId}: not saved (${code})`);
      throw new InternalServerErrorException();
    }
  }

  // takes the oldest due call, pending → transcribing; null when the queue
  // is empty (FR-5)
  async claimNext(operators: string[], now = new Date()): Promise<Call | null> {
    // only our operators' calls are processed (invariant 5)
    const pending = {
      procStatus: ProcStatus.PENDING,
      operator: { in: operators },
    };
    const call = await this.prisma.call.findFirst({
      where: {
        ...pending,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    });
    if (!call) return null;

    const claim = {
      procStatus: ProcStatus.TRANSCRIBING,
      processingStartedAt: now,
    };
    // conditional on `pending`: whoever claimed it between the two queries wins
    const { count } = await this.prisma.call.updateMany({
      where: { id: call.id, ...pending },
      data: claim,
    });
    return count === 1 ? { ...call, ...claim } : null;
  }

  // takes the oldest due transcribed call, transcribed → summarizing, with its
  // transcript; null when there is none. No operator filter: the call passed
  // it already (invariant 5). `text` is null only if the row is missing, which
  // `complete` makes impossible: the caller treats it as a failed attempt.
  async claimTranscribed(
    now = new Date(),
  ): Promise<{ call: Call; text: string | null } | null> {
    const waiting = { procStatus: ProcStatus.TRANSCRIBED };
    const found = await this.prisma.call.findFirst({
      where: {
        ...waiting,
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      include: { transcript: true },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    });
    if (!found) return null;

    const { transcript, ...call } = found;
    const claim = {
      procStatus: ProcStatus.SUMMARIZING,
      processingStartedAt: now,
    };
    // conditional on `transcribed`: whoever claimed it between the two queries wins
    const { count } = await this.prisma.call.updateMany({
      where: { id: call.id, ...waiting },
      data: claim,
    });
    return count === 1
      ? { call: { ...call, ...claim }, text: transcript?.text ?? null }
      : null;
  }

  // Calls left in `transcribing` or `summarizing` by a crash or a restart
  // (FR-9). It counts as an attempt, so a recording that crashes the worker is
  // not retried forever.
  async releaseStale(now = new Date()): Promise<number> {
    const stale = await this.prisma.call.findMany({
      where: {
        procStatus: { in: [ProcStatus.TRANSCRIBING, ProcStatus.SUMMARIZING] },
        processingStartedAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) },
      },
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
    const back = STEP_START[call.procStatus];
    if (!back) return;

    const attempts = call.attempts + 1;
    const exhausted = attempts >= MAX_ATTEMPTS;
    await this.transition(call, {
      attempts,
      error: reason,
      procStatus: exhausted ? ProcStatus.FAILED : back,
      processingStartedAt: null,
      nextAttemptAt: exhausted
        ? null
        : new Date(now.getTime() + attempts * RETRY_STEP_MS),
    });
  }

  // the transcript and the status change together or not at all (invariant 6)
  async complete(call: Call, text: string): Promise<void> {
    // inside the callback use `tx`, never `this.prisma`: that query would run
    // outside the transaction and would not be rolled back
    await this.prisma.$transaction(async (tx) => {
      const moved = await this.transition(
        call,
        {
          procStatus: ProcStatus.TRANSCRIBED,
          attempts: 0,
          error: null,
          processingStartedAt: null,
          nextAttemptAt: null,
        },
        tx,
      );
      // a late result of an attempt that was already released writes nothing
      if (!moved) return;

      await tx.callTranscript.upsert({
        where: { callId: call.id },
        create: { callId: call.id, text },
        update: { text },
      });
    });
  }

  // The note and the status change together or not at all (invariant 6). The
  // ticket of TEL-5.5 will be written in the same transaction.
  // false: a late result of an attempt that was already released, nothing written
  async finish(call: Call, note: CallNote, now = new Date()): Promise<boolean> {
    // inside the callback use `tx`, never `this.prisma`
    return this.prisma.$transaction(async (tx) => {
      return this.transition(
        call,
        {
          procStatus: ProcStatus.DONE,
          hasContent: note.has_content,
          callSummary: note.call_summary,
          isTechnical: note.is_technical,
          error: null,
          processedAt: now,
          processingStartedAt: null,
          nextAttemptAt: null,
        },
        tx,
      );
    });
  }

  async skip(call: Call, reason: string, now = new Date()): Promise<void> {
    await this.transition(call, {
      procStatus: ProcStatus.SKIPPED,
      error: reason,
      processedAt: now,
      processingStartedAt: null,
    });
  }

  // back to the start of its step without using up an attempt
  async postpone(call: Call, reason: string, now = new Date()): Promise<void> {
    const back = STEP_START[call.procStatus];
    if (!back) return;

    await this.transition(call, {
      procStatus: back,
      error: reason,
      processingStartedAt: null,
      nextAttemptAt: new Date(now.getTime() + UNAVAILABLE_PAUSE_MS),
    });
  }

  // Conditional on the status and the claim time the caller was given: a call
  // that was released and claimed again is not ours to change (D-19).
  private async transition(
    call: Call,
    data: Prisma.CallUpdateManyMutationInput,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    const { count } = await db.call.updateMany({
      where: {
        id: call.id,
        procStatus: call.procStatus,
        processingStartedAt: call.processingStartedAt,
      },
      data,
    });
    return count === 1;
  }
}
